# Federation (P2P agent messaging)

Federation lets Prime Agent daemons on different machines pair by a memorable
three-word swarm address and route messages to each other's sessions. Addresses
use an entity–transformation–realm vocabulary inspired by Roger Williams's
*The Metamorphosis of Prime Intellect*, for example
`prime-transcends-cosmos` or `caroline-defies-eternity`.

Every envelope is Ed25519-signed and verified against the key pinned during
explicit pairing (TOFU). WSS protects each daemon-to-relay link. V1 payloads are
signed but not end-to-end encrypted from the relay: the Rust relay treats them
as opaque JSON, but an operator could technically inspect their plaintext.

## Quick start

1. Run a relay (see `federation-relay/`), or use the public test relay:

   ```bash
   federation-relay --listen 0.0.0.0:8787
   export PRIME_AGENT_FEDERATION_RELAY=wss://roger-to-reef.exe.xyz
   ```

2. Start Prime Agent with federation enabled on both sides. The variable is read
   when the **daemon** starts. If one is already running without it, run
   `prime-agent shutdown` first. Bare federation CLI commands auto-launch a
   missing daemon.

3. Get your address and pair:

   ```bash
   prime-agent federation status
   prime-agent federation pair prime-transcends-cosmos
   # remote side:
   prime-agent federation accept caroline-defies-eternity
   ```

4. Send to the peer's root or to one exact remote session:

   ```bash
   prime-agent send prime-transcends-cosmos "Hello, remote root"
   prime-agent send prime-transcends-cosmos/researcher "Review the latest result"
   ```

Blocked peers can be allowed to request a fresh pairing with
`prime-agent federation unblock <phrase>`.

## Native TUI commands

The interactive terminal exposes the same operations as a built-in slash
primitive; they never become model prompts:

```text
/federation
/federation status
/federation peers
/federation pair <phrase>
/federation accept <phrase>
/federation block <phrase>
/federation unblock <phrase>
/federation send <phrase[/agent]> <message>
```

The current swarm address is shown beside the butterfly in both a session TUI
and the global agents view.

## Agent-facing Python API

When federation is available, the bundled `federation` skill is pre-imported in
the IPython kernel. Agents should use it instead of bash or local
`agent_message` routing:

```python
state = await federation.status()
peer_rows = await federation.peers()
await federation.pair("prime-transcends-cosmos")
await federation.accept("caroline-defies-eternity")
receipt = await federation.send(
    "prime-transcends-cosmos/researcher",
    "Compare the hypotheses and reply to my swarm address.",
)
```

`pair`, `accept`, `block`, and `unblock` mutate daemon-wide trust. Model agents
are instructed to call them only on explicit user direction. Sender identity is
host-derived and cannot be supplied or spoofed from Python.

A phrase identifies a daemon, not a synchronized roster. Remote roster discovery
is not automatic: ask its root to run `agent_message.list_agents()` and
`rlm.list_subagents()`, then reply with `federation.send()`.

## How it works

- The supervisor owns one `FederationService`, one relay connection, and the
  identity/peer files under `<agentDir>/federation/`.
- Pairing requests arrive in the root session and as `pending_in` in the peer
  list. Accepted peers are keyed by phrase and pinned public key.
- `phrase/agent` selectors route through the supervisor. Inbound messages are
  checked for pairing, signature, and timestamp freshness, then enter the normal
  local `send_message` path with `phrase/agent` attribution.
- `delivered` means the relay forwarded to a live daemon, not that a remote model
  has already processed the message. `queued` means the in-memory relay stored it
  for an offline peer (currently up to 300 seconds).

## Phrase vocabulary migration

The themed vocabulary is versioned. The first daemon start after upgrading from
the original generic vocabulary rotates the local phrase while preserving the
Ed25519 key. Because trust rows are phrase-keyed, local peer rows are cleared and
both sides must pair again once. New identities use the themed vocabulary from
the start.

## Current limits (v1)

- The relay is in-memory; relay restart drops queued messages.
- A queued message flushed before a receiving daemon has a live session may be
  dropped.
- The relay is the TOFU trust anchor during introduction. Compare key
  fingerprints out-of-band for sensitive pairings.
- Remote sessions are addressable by exact name or active-session ID; there is
  no automatic cross-daemon roster synchronization yet.
