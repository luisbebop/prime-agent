"""Cross-machine Prime Agent federation skill.

All identity, pairing, signatures, routing, and policy live in the TypeScript
supervisor. This module is a typed convenience layer over ``rlm.host_request``.
"""

from __future__ import annotations

from typing import Any

from IPython.display import display
from rlm import host_request

_MESSAGE_DISPLAY_MIME = "application/vnd.prime-agent.agent-message+json"


def _required(value: str, name: str) -> str:
    if not isinstance(value, str):
        raise TypeError(f"{name} must be str, got {type(value).__name__}")
    value = value.strip()
    if not value:
        raise ValueError(f"{name} must not be empty")
    return value


async def _request(request_type: str, payload: dict[str, Any] | None = None) -> Any:
    reply = await host_request(request_type, payload)
    if not isinstance(reply, dict) or "result" not in reply:
        raise RuntimeError(f"{request_type} returned an invalid result")
    return reply["result"]


async def status() -> dict[str, Any]:
    """Return relay connection, this swarm phrase, and local peer records."""
    result = await _request("federation.status")
    if not isinstance(result, dict):
        raise RuntimeError("federation.status returned an invalid result")
    return result


async def peers() -> list[dict[str, Any]]:
    """Return local federation peer records."""
    result = await _request("federation.peers")
    rows = result.get("peers") if isinstance(result, dict) else None
    return rows if isinstance(rows, list) else []


async def pair(phrase: str) -> dict[str, Any]:
    """Request explicit pairing with a remote three-word swarm address."""
    return await _request("federation.pair", {"phrase": _required(phrase, "phrase")})


async def accept(phrase: str) -> dict[str, Any]:
    """Accept an inbound pairing request from ``phrase``."""
    return await _request("federation.accept", {"phrase": _required(phrase, "phrase")})


async def block(phrase: str) -> dict[str, Any]:
    """Block a remote phrase and reject its traffic."""
    return await _request("federation.block", {"phrase": _required(phrase, "phrase")})


async def unblock(phrase: str) -> dict[str, Any]:
    """Remove a block so the phrase can request pairing again."""
    return await _request("federation.unblock", {"phrase": _required(phrase, "phrase")})


async def send(target: str, message: str) -> dict[str, Any]:
    """Send a signed message to ``phrase`` or ``phrase/agent``."""
    receipt = await _request(
        "federation.send",
        {"target": _required(target, "target"), "message": _required(message, "message")},
    )
    if not isinstance(receipt, dict):
        raise RuntimeError("federation.send returned an invalid result")
    try:
        label = "Federation message queued" if receipt.get("deliveryStatus") == "queued" else "Federation message sent"
        display({_MESSAGE_DISPLAY_MIME: receipt, "text/plain": label}, raw=True)
    except Exception:
        pass
    return receipt
