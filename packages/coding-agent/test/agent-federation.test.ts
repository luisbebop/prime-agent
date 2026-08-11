import { describe, expect, it, vi } from "vitest";
import { type AgentFederationController, createAgentFederationHostHandlers } from "../src/core/agent-federation.js";

function controller(): AgentFederationController {
	return {
		status: vi.fn(async () => ({
			enabled: true,
			relayUrl: "wss://relay.example",
			connected: true,
			phrase: "prime-transcends-cosmos",
			peers: [],
		})),
		peers: vi.fn(async () => []),
		pair: vi.fn(async (phrase) => ({ status: "requested", phrase })),
		accept: vi.fn(async (phrase) => ({ status: "paired", phrase })),
		block: vi.fn(async (phrase) => ({ status: "blocked", phrase })),
		unblock: vi.fn(async (phrase) => ({ status: "unblocked", phrase })),
		send: vi.fn(async (target, message) => ({
			id: "message-id",
			source: "agent_message" as const,
			target: { activeSessionId: target, sessionId: "remote", sessionName: target },
			message,
			deliveryStatus: "delivered" as const,
			deliveredAt: "2026-08-11T00:00:00.000Z",
			deliveryMode: "steer" as const,
		})),
	};
}

describe("agent federation host handlers", () => {
	it("wraps domain status fields below result so they cannot overwrite kernel control status", async () => {
		const handlers = createAgentFederationHostHandlers(controller());
		await expect(handlers["federation.accept"]!({ phrase: "caroline-defies-eternity" })).resolves.toEqual({
			result: { status: "paired", phrase: "caroline-defies-eternity" },
		});
		await expect(handlers["federation.block"]!({ phrase: "caroline-defies-eternity" })).resolves.toEqual({
			result: { status: "blocked", phrase: "caroline-defies-eternity" },
		});
	});

	it("validates target/message and never accepts sender identity", async () => {
		const target = controller();
		const handlers = createAgentFederationHostHandlers(target);
		await handlers["federation.send"]!({
			target: "prime-transcends-cosmos/researcher",
			message: "hello",
			from: "spoofed",
		});
		expect(target.send).toHaveBeenCalledWith("prime-transcends-cosmos/researcher", "hello");
		await expect(handlers["federation.send"]!({ target: "", message: "hello" })).rejects.toThrow(
			"target must be a non-empty string",
		);
	});
});
