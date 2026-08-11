// federation-relay smoke test (Federation Relay Protocol v1).
// Starts the release binary on a test port and verifies protocol behavior
// with two/three WebSocket clients using Node's built-in WebSocket global.
// Usage: node smoke-test.mjs   (exit code 0 = all passed, 1 = failure)

import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(__dirname, 'target', 'release', 'federation-relay');
const ADDR = '127.0.0.1:18787';
const URL = `ws://${ADDR}`;

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -- ' + detail}`);
}

function waitFor(fn, timeoutMs, what) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (fn()) { clearInterval(iv); resolve(); }
      else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); reject(new Error(`timeout waiting for ${what}`)); }
    }, 25);
  });
}

class Client {
  static async connect(url) {
    const c = new Client();
    c.queue = [];
    c.waiters = [];
    c.ws = new WebSocket(url);
    c.closeInfo = null;
    c.closed = new Promise(res => {
      c.ws.addEventListener('close', ev => { c.closeInfo = { code: ev.code }; res(); });
    });
    c.ws.addEventListener('message', ev => {
      let m;
      try { m = JSON.parse(ev.data); } catch { m = { __raw: String(ev.data) }; }
      if (c.waiters.length) c.waiters.shift()(m);
      else c.queue.push(m);
    });
    await new Promise((res, rej) => {
      c.ws.addEventListener('open', res, { once: true });
      c.ws.addEventListener('error', () => rej(new Error('ws connect error')), { once: true });
    });
    return c;
  }
  next(timeoutMs = 3000) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout waiting for message')), timeoutMs);
      this.waiters.push(m => { clearTimeout(t); res(m); });
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  close() { try { this.ws.close(); } catch {} }
}

// ---- start the relay ----
const server = spawn(BIN, ['--listen', ADDR], { stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '', stderr = '';
server.stdout.on('data', d => { stdout += d; });
server.stderr.on('data', d => { stderr += d; });
server.on('exit', code => { if (code !== null && code !== 0) console.error(`relay exited early with code ${code}`); });

const hardTimeout = setTimeout(() => {
  console.error('FAIL  global timeout');
  server.kill('SIGKILL');
  process.exit(1);
}, 30000);

try {
  await waitFor(() => stdout.includes('listening on'), 5000, 'relay startup');
  check('relay starts and prints bound addr', true);

  // 1+2: A and B claim phrases
  const a = await Client.connect(URL);
  a.send({ type: 'hello', phrase: 'cosmic-star-spiral', pubkey: 'ed25519:AAAA', version: 1 });
  const w1 = await a.next();
  check('A welcome', w1.type === 'welcome' && w1.phrase === 'cosmic-star-spiral', JSON.stringify(w1));

  const b = await Client.connect(URL);
  b.send({ type: 'hello', phrase: 'amber-forest-comet', pubkey: 'ed25519:BBBB', version: 1 });
  const w2 = await b.next();
  check('B welcome', w2.type === 'welcome' && w2.phrase === 'amber-forest-comet', JSON.stringify(w2));

  // 3: resolve found + online
  a.send({ type: 'resolve', phrase: 'amber-forest-comet' });
  const r1 = await a.next();
  check('resolve found+online',
    r1.type === 'resolved' && r1.phrase === 'amber-forest-comet' && r1.found === true &&
    r1.online === true && r1.pubkey === 'ed25519:BBBB', JSON.stringify(r1));

  // 4: live deliver A -> B
  a.send({ type: 'send', id: 'm1', to: 'amber-forest-comet', payload: { hello: 'world' } });
  const [s1, d1] = await Promise.all([a.next(), b.next()]);
  check('sent queued=false', s1.type === 'sent' && s1.id === 'm1' && s1.queued === false, JSON.stringify(s1));
  check('live deliver A->B',
    d1.type === 'deliver' && d1.from === 'cosmic-star-spiral' && d1.payload && d1.payload.hello === 'world',
    JSON.stringify(d1));

  // 5: C claims then disconnects
  const c1 = await Client.connect(URL);
  c1.send({ type: 'hello', phrase: 'delta-ember-wolf', pubkey: 'ed25519:CCCC', version: 1 });
  const w3 = await c1.next();
  check('C welcome', w3.type === 'welcome' && w3.phrase === 'delta-ember-wolf', JSON.stringify(w3));
  c1.close();
  await c1.closed;
  await waitFor(() => stderr.includes('disconnect') && stderr.includes('delta-ember-wolf'), 3000, 'server noticing C disconnect');

  // 6: resolve while C offline -> found:true, online:false
  a.send({ type: 'resolve', phrase: 'delta-ember-wolf' });
  const r2 = await a.next();
  check('resolve C while offline (found, not online)',
    r2.type === 'resolved' && r2.found === true && r2.online === false && r2.pubkey === 'ed25519:CCCC',
    JSON.stringify(r2));

  // 7: queued send to offline C
  a.send({ type: 'send', id: 'm2', to: 'delta-ember-wolf', payload: { queued: 'yes' } });
  const s2 = await a.next();
  check('sent queued=true for offline C', s2.type === 'sent' && s2.id === 'm2' && s2.queued === true, JSON.stringify(s2));

  // 8: C reconnects (same pubkey) -> welcome first, then flushed deliver
  const c2 = await Client.connect(URL);
  c2.send({ type: 'hello', phrase: 'delta-ember-wolf', pubkey: 'ed25519:CCCC', version: 1 });
  const w4 = await c2.next();
  check('C reconnect welcome comes first', w4.type === 'welcome' && w4.phrase === 'delta-ember-wolf', JSON.stringify(w4));
  const d2 = await c2.next();
  check('queued deliver flushed right after welcome',
    d2.type === 'deliver' && d2.from === 'cosmic-star-spiral' && d2.payload && d2.payload.queued === 'yes',
    JSON.stringify(d2));

  // 9: conflicting claim with different pubkey -> phrase_taken + close
  const d = await Client.connect(URL);
  d.send({ type: 'hello', phrase: 'cosmic-star-spiral', pubkey: 'ed25519:DDDD', version: 1 });
  const e1 = await d.next();
  check('phrase_taken on conflicting claim', e1.type === 'error' && e1.code === 'phrase_taken', JSON.stringify(e1));
  await Promise.race([d.closed, delay(2000)]);
  check('server closes conflicting connection', d.closeInfo !== null, 'no close frame');

  // 10: send to never-claimed phrase -> unknown_phrase with echoed id
  a.send({ type: 'send', id: 'm3', to: 'nobody-nowhere-xyz', payload: { x: 1 } });
  const e2 = await a.next();
  check('unknown_phrase on send to nobody',
    e2.type === 'error' && e2.code === 'unknown_phrase' && e2.id === 'm3', JSON.stringify(e2));

  a.close(); b.close(); c2.close();
} catch (err) {
  check('unexpected exception', false, (err && err.stack) || String(err));
} finally {
  clearTimeout(hardTimeout);
  server.kill('SIGKILL');
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) {
  console.error('SMOKE TEST FAILED');
  process.exit(1);
}
console.log('SMOKE TEST OK');
process.exit(0);
