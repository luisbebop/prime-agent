// federation-relay: a dumb WebSocket router for prime-agent federation.
// Implements Federation Relay Protocol v1 (see PROTOCOL.md).
// The relay does NOT verify signatures and never inspects `payload` beyond size limits.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{SecondsFormat, Utc};
use dashmap::mapref::entry::Entry;
use dashmap::DashMap;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

// ---- limits from PROTOCOL.md ----
const MAX_FRAME_SIZE: usize = 256 * 1024; // max WebSocket frame/message: 256 KiB
const MAX_PAYLOAD_BYTES: usize = 64 * 1024; // max serialized `payload`: 64 KiB
const QUEUE_CAP: usize = 100; // offline queue per target phrase
const QUEUE_TTL: Duration = Duration::from_secs(300); // offline message TTL
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
const RATE_PER_SEC: f64 = 30.0; // sends per second per connection (token bucket)
const RATE_BURST: f64 = 60.0; // token bucket burst capacity

fn ts() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

macro_rules! log {
    ($level:expr, $($arg:tt)*) => {
        eprintln!("{} {:<5} {}", crate::ts(), $level, format!($($arg)*))
    };
}

/// Outbound control for a live connection, processed by its owning task.
enum Out {
    Text(String),
    Close,
}

struct LiveConn {
    id: u64,
    tx: mpsc::UnboundedSender<Out>,
}

struct QueuedMsg {
    from: String,
    payload: Value,
    at: Instant,
}

#[derive(Default)]
struct State {
    /// phrase -> pubkey for every phrase ever claimed (kept for process lifetime).
    registry: DashMap<String, String>,
    /// phrase -> currently connected client.
    live: DashMap<String, LiveConn>,
    /// target phrase -> FIFO of offline messages.
    queues: DashMap<String, VecDeque<QueuedMsg>>,
}

/// Token bucket: 30 msg/s refill, 60 burst (per connection, applies to `send`).
struct TokenBucket {
    tokens: f64,
    last: Instant,
}

impl TokenBucket {
    fn new() -> Self {
        TokenBucket { tokens: RATE_BURST, last: Instant::now() }
    }
    fn try_take(&mut self) -> bool {
        let now = Instant::now();
        let elapsed = now.duration_since(self.last).as_secs_f64();
        self.tokens = (self.tokens + elapsed * RATE_PER_SEC).min(RATE_BURST);
        self.last = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

/// phrase: lowercase words joined by '-', each word [a-z]+.
fn valid_phrase(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 256
        && p.split('-')
            .all(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_lowercase()))
}

fn error_frame(code: &str, id: Option<&str>, message: &str) -> String {
    let mut v = json!({"type": "error", "code": code, "message": message});
    if let Some(i) = id {
        v["id"] = Value::String(i.to_string());
    }
    v.to_string()
}

enum Route {
    Live,
    Offline,
    Unknown,
}

/// Route a payload: if target is live, enqueue a `deliver` to its connection task.
fn route(state: &State, from: &str, to: &str, payload: &Value) -> Route {
    if let Some(lc) = state.live.get(to) {
        let deliver = json!({"type": "deliver", "from": from, "payload": payload}).to_string();
        if lc.tx.send(Out::Text(deliver)).is_ok() {
            return Route::Live;
        }
        // stale handle: fall through and treat as offline
    }
    if state.registry.contains_key(to) {
        Route::Offline
    } else {
        Route::Unknown
    }
}

/// Enqueue an offline message (per-target FIFO, cap 100, TTL 300s).
fn enqueue(state: &State, to: &str, from: &str, payload: Value) {
    let now = Instant::now();
    let mut q = state.queues.entry(to.to_string()).or_default();
    // drop expired messages from the front
    while let Some(f) = q.front() {
        if now.duration_since(f.at) > QUEUE_TTL {
            q.pop_front();
        } else {
            break;
        }
    }
    // enforce cap by dropping the oldest
    while q.len() >= QUEUE_CAP {
        q.pop_front();
        log!("ERROR", "queue_full_drop_oldest to={}", to);
    }
    q.push_back(QueuedMsg { from: from.to_string(), payload, at: now });
}

/// Drain all queued messages for a phrase (dropping expired ones).
fn take_pending(state: &State, phrase: &str) -> Vec<QueuedMsg> {
    let mut out = Vec::new();
    if let Some(mut q) = state.queues.get_mut(phrase) {
        let now = Instant::now();
        while let Some(m) = q.pop_front() {
            if now.duration_since(m.at) <= QUEUE_TTL {
                out.push(m);
            } else {
                log!("INFO", "queue_drop_expired to={} from={}", phrase, m.from);
            }
        }
    }
    state.queues.remove_if(phrase, |_, q| q.is_empty());
    out
}

fn parse_listen() -> String {
    let mut listen = "127.0.0.1:8787".to_string();
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        if a == "--listen" {
            match args.next() {
                Some(v) => listen = v,
                None => {
                    eprintln!("--listen requires a value");
                    std::process::exit(2);
                }
            }
        } else if let Some(v) = a.strip_prefix("--listen=") {
            listen = v.to_string();
        } else if a == "--help" || a == "-h" {
            println!("federation-relay [--listen ADDR]  (default 127.0.0.1:8787)");
            std::process::exit(0);
        } else {
            eprintln!("unknown argument: {}", a);
            std::process::exit(2);
        }
    }
    listen
}

#[tokio::main]
async fn main() {
    let listen = parse_listen();
    let listener = match TcpListener::bind(&listen).await {
        Ok(l) => l,
        Err(e) => {
            log!("ERROR", "bind_failed addr={} err={}", listen, e);
            std::process::exit(1);
        }
    };
    let bound = listener.local_addr().expect("local_addr");
    println!("federation-relay listening on {}", bound);
    log!("INFO", "listening addr={}", bound);

    let state = Arc::new(State::default());

    // Periodic sweeper: drop expired offline messages.
    {
        let st = state.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let now = Instant::now();
                let keys: Vec<String> = st.queues.iter().map(|e| e.key().clone()).collect();
                for k in keys {
                    if let Some(mut q) = st.queues.get_mut(&k) {
                        let before = q.len();
                        while let Some(f) = q.front() {
                            if now.duration_since(f.at) > QUEUE_TTL {
                                q.pop_front();
                            } else {
                                break;
                            }
                        }
                        let dropped = before - q.len();
                        if dropped > 0 {
                            log!("INFO", "queue_sweep to={} expired={}", k, dropped);
                        }
                    }
                    st.queues.remove_if(&k, |_, q| q.is_empty());
                }
            }
        });
    }

    let mut next_id: u64 = 1;
    loop {
        match listener.accept().await {
            Ok((stream, peer)) => {
                let id = next_id;
                next_id += 1;
                log!("INFO", "accept conn={} peer={}", id, peer);
                let st = state.clone();
                tokio::spawn(async move {
                    handle_conn(stream, st, id).await;
                });
            }
            Err(e) => log!("ERROR", "accept_failed err={}", e),
        }
    }
}

enum First {
    Hello(Value),
    NotHello,
    Gone,
}

async fn handle_conn(stream: TcpStream, state: Arc<State>, conn_id: u64) {
    let peer = stream
        .peer_addr()
        .map(|a| a.to_string())
        .unwrap_or_else(|_| "?".to_string());

    let cfg = WebSocketConfig {
        max_frame_size: Some(MAX_FRAME_SIZE),
        max_message_size: Some(MAX_FRAME_SIZE),
        ..Default::default()
    };
    let mut ws: WebSocketStream<TcpStream> =
        match tokio_tungstenite::accept_async_with_config(stream, Some(cfg)).await {
            Ok(ws) => ws,
            Err(e) => {
                log!("ERROR", "handshake_failed conn={} peer={} err={}", conn_id, peer, e);
                return;
            }
        };

    // ---- phase 1: first message must be hello, within 10s of connect ----
    let first = tokio::time::timeout(HELLO_TIMEOUT, async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Text(t))) => match serde_json::from_str::<Value>(&t) {
                    Ok(v) if v.get("type").and_then(Value::as_str) == Some("hello") => {
                        return First::Hello(v)
                    }
                    _ => return First::NotHello,
                },
                Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => {
                    let _ = ws.flush().await; // flush queued pong
                }
                Some(Ok(_)) => return First::NotHello, // binary first frame
                Some(Err(_)) | None => return First::Gone,
            }
        }
    })
    .await;

    let hello = match first {
        Ok(First::Hello(v)) => v,
        Ok(First::NotHello) => {
            let _ = ws
                .send(Message::Text(error_frame("expected_hello", None, "first message must be hello")))
                .await;
            let _ = ws.send(Message::Close(None)).await;
            log!("ERROR", "expected_hello conn={} peer={}", conn_id, peer);
            return;
        }
        Ok(First::Gone) => {
            log!("INFO", "closed_before_hello conn={} peer={}", conn_id, peer);
            return;
        }
        Err(_) => {
            // no hello within 10s -> close
            let _ = ws.send(Message::Close(None)).await;
            log!("ERROR", "hello_timeout conn={} peer={}", conn_id, peer);
            return;
        }
    };

    // ---- validate hello fields ----
    let phrase = hello.get("phrase").and_then(Value::as_str).unwrap_or("");
    let pubkey = hello.get("pubkey").and_then(Value::as_str).unwrap_or("");
    let version_ok = match hello.get("version") {
        None => true,
        Some(v) => v.as_u64() == Some(1) || v.as_i64() == Some(1),
    };
    if !valid_phrase(phrase) || pubkey.is_empty() || !version_ok {
        let _ = ws
            .send(Message::Text(error_frame("expected_hello", None, "malformed hello")))
            .await;
        let _ = ws.send(Message::Close(None)).await;
        log!("ERROR", "malformed_hello conn={} peer={}", conn_id, peer);
        return;
    }
    let phrase = phrase.to_string();
    let pubkey = pubkey.to_string();

    // ---- phase 2: claim phrase ----
    match state.registry.entry(phrase.clone()) {
        Entry::Occupied(e) => {
            if e.get() != &pubkey {
                // claimed (now or previously) by a different pubkey
                let _ = ws
                    .send(Message::Text(error_frame(
                        "phrase_taken",
                        None,
                        "phrase claimed by a different pubkey",
                    )))
                    .await;
                let _ = ws.send(Message::Close(None)).await;
                log!("ERROR", "phrase_taken phrase={} conn={} peer={}", phrase, conn_id, peer);
                return;
            }
        }
        Entry::Vacant(e) => {
            e.insert(pubkey.clone());
        }
    }

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Out>();
    if let Some(old) = state.live.insert(
        phrase.clone(),
        LiveConn { id: conn_id, tx: out_tx.clone() },
    ) {
        // same-pubkey reclaim: replace (drop) the old connection
        let _ = old.tx.send(Out::Close);
        log!("INFO", "reclaim phrase={} old_conn={} new_conn={}", phrase, old.id, conn_id);
    }
    log!("INFO", "claim phrase={} pubkey={} conn={} peer={}", phrase, pubkey, conn_id, peer);

    // welcome first, then flush queued offline messages (spec ordering).
    let welcome = json!({"type": "welcome", "phrase": phrase}).to_string();
    if ws.send(Message::Text(welcome)).await.is_err() {
        state.live.remove_if(&phrase, |_, lc| lc.id == conn_id);
        return;
    }

    let pending = take_pending(&state, &phrase);
    if !pending.is_empty() {
        log!("INFO", "queue_flush phrase={} count={}", phrase, pending.len());
    }
    let mut sent = 0usize;
    let mut flush_ok = true;
    for m in &pending {
        let d = json!({"type": "deliver", "from": m.from, "payload": m.payload}).to_string();
        if ws.send(Message::Text(d)).await.is_err() {
            flush_ok = false;
            break;
        }
        sent += 1;
    }
    if !flush_ok {
        // re-queue the unsent remainder, preserving order and original timestamps
        let rest: Vec<QueuedMsg> = pending.into_iter().skip(sent).collect();
        if !rest.is_empty() {
            let mut q = state.queues.entry(phrase.clone()).or_default();
            for m in rest.into_iter().rev() {
                q.push_front(m);
            }
        }
        state.live.remove_if(&phrase, |_, lc| lc.id == conn_id);
        return;
    }

    // ---- phase 3: main loop ----
    let mut bucket = TokenBucket::new();
    loop {
        tokio::select! {
            out = out_rx.recv() => {
                match out {
                    Some(Out::Text(t)) => {
                        if ws.send(Message::Text(t)).await.is_err() {
                            break;
                        }
                    }
                    Some(Out::Close) => {
                        let _ = ws.send(Message::Close(None)).await;
                        break;
                    }
                    None => break,
                }
            }
            msg = ws.next() => {
                match msg {
                    None => break,
                    Some(Err(e)) => {
                        log!("ERROR", "read_error phrase={} conn={} err={}", phrase, conn_id, e);
                        break;
                    }
                    Some(Ok(Message::Close(_))) => break,
                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => {
                        let _ = ws.flush().await; // flush queued pong
                    }
                    Some(Ok(Message::Binary(_))) => {
                        let _ = ws
                            .send(Message::Text(error_frame("bad_message", None, "binary frames not supported")))
                            .await;
                    }
                    Some(Ok(Message::Frame(_))) => {} // raw frames: ignore
                    Some(Ok(Message::Text(t))) => {
                        handle_text(&state, &mut ws, &phrase, conn_id, &t, &mut bucket).await;
                    }
                }
            }
        }
    }

    // release the live slot; registry keeps phrase -> pubkey for the process lifetime
    state.live.remove_if(&phrase, |_, lc| lc.id == conn_id);
    log!("INFO", "disconnect phrase={} conn={} peer={}", phrase, conn_id, peer);
}

async fn handle_text(
    state: &State,
    ws: &mut WebSocketStream<TcpStream>,
    from: &str,
    conn_id: u64,
    text: &str,
    bucket: &mut TokenBucket,
) {
    let v: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => {
            let _ = ws
                .send(Message::Text(error_frame("bad_message", None, "invalid JSON")))
                .await;
            log!("ERROR", "bad_json conn={}", conn_id);
            return;
        }
    };

    match v.get("type").and_then(Value::as_str) {
        Some("resolve") => {
            let target = v.get("phrase").and_then(Value::as_str).unwrap_or("");
            if target.is_empty() {
                let _ = ws
                    .send(Message::Text(error_frame("bad_message", None, "resolve requires phrase")))
                    .await;
                return;
            }
            let reg = state.registry.get(target).map(|r| r.clone());
            let online = state.live.contains_key(target);
            let reply = match reg {
                Some(pk) => json!({
                    "type": "resolved", "phrase": target,
                    "found": true, "online": online, "pubkey": pk,
                }),
                None => json!({
                    "type": "resolved", "phrase": target,
                    "found": false, "online": false,
                }),
            };
            let _ = ws.send(Message::Text(reply.to_string())).await;
        }
        Some("send") => {
            let id = v.get("id").and_then(Value::as_str).map(str::to_string);
            let to = v.get("to").and_then(Value::as_str).map(str::to_string);
            let payload = v.get("payload").cloned();
            let (id, to, payload) = match (id, to, payload) {
                (Some(i), Some(t), Some(p)) if !t.is_empty() && p.is_object() => (i, t, p),
                _ => {
                    let _ = ws
                        .send(Message::Text(error_frame(
                            "bad_message",
                            None,
                            "send requires id, to, and object payload",
                        )))
                        .await;
                    return;
                }
            };
            // 64 KiB serialized payload limit
            let size = serde_json::to_vec(&payload).map(|b| b.len()).unwrap_or(usize::MAX);
            if size > MAX_PAYLOAD_BYTES {
                let _ = ws
                    .send(Message::Text(error_frame("too_large", Some(&id), "payload exceeds 64KiB")))
                    .await;
                log!("ERROR", "too_large from={} to={} bytes={}", from, to, size);
                return;
            }
            // 30 msg/s, burst 60, per connection
            if !bucket.try_take() {
                let _ = ws
                    .send(Message::Text(error_frame("rate_limited", Some(&id), "send rate exceeded")))
                    .await;
                log!("ERROR", "rate_limited from={} conn={}", from, conn_id);
                return;
            }
            match route(state, from, &to, &payload) {
                Route::Live => {
                    let reply = json!({"type": "sent", "id": id, "queued": false}).to_string();
                    let _ = ws.send(Message::Text(reply)).await;
                    log!("INFO", "send from={} to={} bytes={} queued=false", from, to, size);
                }
                Route::Offline => {
                    enqueue(state, &to, from, payload);
                    let reply = json!({"type": "sent", "id": id, "queued": true}).to_string();
                    let _ = ws.send(Message::Text(reply)).await;
                    log!("INFO", "send from={} to={} bytes={} queued=true", from, to, size);
                }
                Route::Unknown => {
                    let _ = ws
                        .send(Message::Text(error_frame("unknown_phrase", Some(&id), "no such phrase")))
                        .await;
                    log!("ERROR", "unknown_phrase from={} to={}", from, to);
                }
            }
        }
        Some("hello") => {
            let _ = ws
                .send(Message::Text(error_frame(
                    "bad_message",
                    None,
                    "already greeted; exactly one phrase per connection",
                )))
                .await;
        }
        _ => {
            let _ = ws
                .send(Message::Text(error_frame("bad_message", None, "unknown message type")))
                .await;
            log!("ERROR", "unknown_type conn={}", conn_id);
        }
    }
}
