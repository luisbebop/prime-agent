# Federation Relay Protocol v1

The relay is a **dumb router**. It does NOT verify signatures, does NOT know about
pairing, and never inspects `payload` beyond size limits. All trust logic lives in
the prime-agent daemons (the clients).

## Transport

- WebSocket, JSON text frames, one JSON object per frame.
- Server listens on a TCP addr, e.g. `federation-relay --listen 127.0.0.1:8787`.
- Server must respond to WebSocket ping frames (tungstenite does this automatically).
- Max frame size: 256 KiB. Max `payload` (serialized): 64 KiB.

## Client -> Server messages

### hello (must be first message)
```json
{"type":"hello","phrase":"cosmic-star-spiral","pubkey":"ed25519:BASE64","version":1}
```
- `phrase`: lowercase words joined by `-`, each word `[a-z]+`. Validate format.
- Claims `phrase` for this connection.
- If already claimed by a *different* pubkey -> `{"type":"error","code":"phrase_taken"}` and close.
- If claimed by the *same* pubkey (reconnect) -> replace the old connection (drop it).
- On success reply: `{"type":"welcome","phrase":"cosmic-star-spiral"}`
- After welcome, flush any queued offline messages for this phrase (see send).
- If the first message is not hello, or hello is malformed -> error `expected_hello`, close.
- A connection that has not hello'd within 10s of connect -> close.

### resolve
```json
{"type":"resolve","phrase":"amber-forest-comet"}
```
Reply:
```json
{"type":"resolved","phrase":"amber-forest-comet","found":true,"online":true,"pubkey":"ed25519:BASE64"}
```
- `pubkey` present iff found. `online` = currently connected.

### send
```json
{"type":"send","id":"msg_abc123","to":"amber-forest-comet","payload":{ "...":"opaque, any JSON object" }}
```
- If `to` is connected: forward immediately (see deliver), reply
  `{"type":"sent","id":"msg_abc123","queued":false}`.
- If `to` is known but offline: enqueue (per-target FIFO, max 100 messages, TTL 300s),
  reply `{"type":"sent","id":"msg_abc123","queued":true}`.
- If `to` is unknown phrase: reply `{"type":"error","id":"msg_abc123","code":"unknown_phrase"}`.
- If payload too large / rate exceeded: `{"type":"error","id":"msg_abc123","code":"too_large"|"rate_limited"}`.

## Server -> Client messages

### deliver
```json
{"type":"deliver","from":"cosmic-star-spiral","payload":{ "...":"opaque" }}
```
Sent immediately for live messages, or in a batch right after `welcome` for queued ones.

### error
```json
{"type":"error","code":"...","id":"optional-echo-of-send-id","message":"human readable"}
```

## Limits (server-enforced)

| Limit | Value |
|---|---|
| WebSocket frame | 256 KiB |
| payload (serialized JSON) | 64 KiB |
| sends per connection | 30 msg/s (token bucket, burst 60) |
| offline queue per target phrase | 100 messages |
| offline message TTL | 300 s |
| hello timeout | 10 s |
| phrases per connection | exactly 1 |

## Notes

- Phrases are released when their owning connection closes (a `known` phrase with no
  live connection remains resolvable — `found:true, online:false` — as long as the
  server runs; keep a registry of all ever-claimed phrase -> pubkey for the process
  lifetime; reject re-claim with different pubkey).
- No persistence required for v1 (in-memory is fine).
- Log claims, sends (from,to,bytes,queued), and errors to stderr with timestamps.
- `--listen` flag (default `127.0.0.1:8787`); print the bound addr on startup.
