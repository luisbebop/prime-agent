---
name: federation
description: Pair with remote Prime Agent daemons by three-word swarm address, inspect federation peers, and send signed cross-machine agent messages without shelling out to the CLI.
---

# Federation

Use the preloaded `federation` Python module for cross-machine swarm operations.
Do not run `prime-agent federation ...` through bash when these functions are
available—the host bridge preserves the current agent's session identity and
uses the daemon supervisor directly.

```python
state = await federation.status()
peers = await federation.peers()
await federation.pair("prime-transcends-cosmos")
await federation.accept("caroline-defies-eternity")
receipt = await federation.send(
    "prime-transcends-cosmos/researcher",
    "Compare the two hypotheses and reply to my swarm address.",
)
```

## API

- `await federation.status()` — relay URL, connected state, this daemon's
  three-word phrase, and local peer records.
- `await federation.peers()` — peer rows with `phrase`, `status`, pinned
  `pubkey`, and `updatedAt`.
- `await federation.pair(phrase)` — send a pairing request. The remote user or
  agent must explicitly accept it.
- `await federation.accept(phrase)` — accept an inbound `pending_in` request.
- `await federation.block(phrase)` — reject future traffic from that phrase.
- `await federation.unblock(phrase)` — remove a block so a fresh pairing can be requested.
- `await federation.send(target, message)` — send to a paired remote daemon.
  A bare phrase targets its root; `phrase/agent-name-or-id` targets one session.

## Coordination rules

- A phrase identifies a daemon, not one agent. A daemon can host multiple root
  sessions and recursive children.
- Remote rosters are not synchronized automatically. Ask the remote root to run
  `agent_message.list_agents()` / `rlm.list_subagents()` and reply with
  `federation.send()` when you need its roster.
- Pairing is TOFU: the relay introduces a key, and both daemons pin it after
  explicit acceptance. Signatures authenticate subsequent messages; v1 payloads
  are not end-to-end encrypted from the relay.
- If the relay environment was added after the daemon started, the user must
  restart the daemon before federation becomes available.
