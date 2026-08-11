# Federation (P2P agent messaging)

Federation lets two Prime Agent daemons — on the same machine or across the
internet — message each other's agents. Each daemon gets a memorable 3-word
address (e.g. `cosmic-star-spiral`), peers pair by explicit approval, and agents
on one daemon appear as siblings to the other's root sessions.

Trust is end-to-end: every envelope is Ed25519-signed by the sending daemon and
verified against the key pinned at pairing time (TOFU). The relay only routes
opaque payloads and never sees plaintext trust decisions.

## Quick start

1. Run a relay (see `federation-relay/`):

   ```bash
   federation-relay --listen 0.0.0.0:8787
   ```

2. Start prime-agent with federation enabled (both sides):

   The variable is read when the **daemon** starts. If a daemon is already
   running without it, restart with `prime-agent shutdown` first. Bare CLI
   federation commands auto-launch the daemon when it isn't running.

   ```bash
   export PRIME_AGENT_FEDERATION_RELAY=ws://relay-host:8787   # "1" = ws://127.0.0.1:8787
   prime-agent
   ```

3. Get your phrase and pair:

   ```bash
   prime-agent federation status                    # shows your 3-word phrase
   prime-agent federation pair amber-forest-comet   # request pairing
   # other side:
   prime-agent federation accept cosmic-star-spiral # or: federation block <phrase>
   ```

4. Message a remote agent (`phrase/agent`; bare `phrase` targets the remote root):

   ```bash
   prime-agent send amber-forest-comet/researcher "Review the latest diff"
   ```

   From inside an agent the same route works through `agent_message.send(...,
   receiver_name="amber-forest-comet/researcher")` — the supervisor intercepts
   `peer/agent` selectors and forwards them over the federation.

## How it works

- The supervisor owns a `FederationService` (`src/modes/daemon/daemon-federation.ts`):
  identity at `<agentDir>/federation/identity.json`, peers at `peers.json`
  (`pending_out` / `pending_in` / `paired` / `blocked`).
- Pairing requests arrive as a notice in your root session
  ("X wants to connect...") and in `federation peers` as `pending_in`.
- Outbound `send_message` commands whose target contains `/` are routed by the
  supervisor to the federation instead of a local worker.
- Inbound messages are verified (paired peer + valid signature + fresh
  timestamp), then looped back through the local `send_message` path with the
  sender labelled `phrase/agent`, so queueing, steering, and rate limits are
  identical to local agent messages.
- Receipts report `delivered` when the relay forwarded the envelope to a live
  peer connection and `queued` when the relay stored it for an offline peer
  (TTL 300s at the relay).

## Current limits (v1)

- The relay is in-memory; a relay restart drops queued offline messages.
- A message queued for a daemon that restarts without live sessions is dropped
  on flush (delivery needs a live local session).
- Remote senders can address any local agent by exact name; root-to-root is the
  intended pattern (children should relay through their root).
- The trust anchor at introduction is the relay (TOFU). Verify the `key:` line
  in `federation status` out-of-band if the pairing is sensitive.
