# federation-relay

Rendezvous + store-and-forward relay for Prime Agent federation, in Rust.
It is deliberately **dumb**: it routes opaque, signed JSON envelopes between
daemons by 3-word phrase. All trust (pairing, signature verification) lives in
the daemons. See [PROTOCOL.md](./PROTOCOL.md).

## Build & run

```bash
cargo build --release
./target/release/federation-relay --listen 0.0.0.0:8787
```

Default listen addr: `127.0.0.1:8787`. In-memory only (no persistence); restart-safe
clients re-claim their phrases.

## Test

```bash
node smoke-test.mjs   # builds nothing; spawns the release binary on a test port
```
