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

## Deployment (exe.dev)

A public instance runs at `wss://roger-to-reef.exe.xyz` (exe.dev VM, HTTPS proxy → 127.0.0.1:8000).
Cross-compiled from macOS with:

```bash
RUSTFLAGS="-C linker=rust-lld -C target-feature=+crt-static" \
  cargo build --release --target x86_64-unknown-linux-musl
```

On the VM it runs as a systemd user service (`~/.config/systemd/user/federation-relay.service`,
`Restart=always`, lingering enabled). The exe.dev edge proxy must be public:
`ssh exe.dev` then `share set-public <vm>`.
