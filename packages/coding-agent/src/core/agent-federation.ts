import type { AgentSessionMessageReceipt } from "./agent-messages.js";
import type { HostRequestHandlers } from "./kernel/index.js";

export const FEDERATION_SKILL_NAME = "federation";

export type AgentFederationPeerStatus = "pending_out" | "pending_in" | "paired" | "blocked";

export interface AgentFederationPeer {
	phrase: string;
	pubkey: string;
	status: AgentFederationPeerStatus;
	updatedAt: string;
}

export interface AgentFederationStatus {
	enabled: boolean;
	relayUrl: string;
	connected: boolean;
	phrase?: string;
	pubkeyShort?: string;
	peers: AgentFederationPeer[];
}

export interface AgentFederationMutationResult {
	status: string;
	phrase: string;
}

export interface AgentFederationController {
	status(): Promise<AgentFederationStatus>;
	peers(): Promise<AgentFederationPeer[]>;
	pair(phrase: string): Promise<AgentFederationMutationResult>;
	accept(phrase: string): Promise<AgentFederationMutationResult>;
	block(phrase: string): Promise<AgentFederationMutationResult>;
	unblock(phrase: string): Promise<AgentFederationMutationResult>;
	send(target: string, message: string): Promise<AgentSessionMessageReceipt>;
}

function requireNonEmptyString(payload: Record<string, unknown>, field: string, requestType: string): string {
	const value = payload[field];
	if (typeof value !== "string" || !value.trim()) {
		throw new Error(`${requestType} ${field} must be a non-empty string`);
	}
	return value.trim();
}

/** Typed host bridge used by the bundled federation Python skill. */
export function createAgentFederationHostHandlers(controller: AgentFederationController): HostRequestHandlers {
	return {
		"federation.status": async () => ({ result: await controller.status() }),
		"federation.peers": async () => ({ result: { peers: await controller.peers() } }),
		"federation.pair": async (payload) => ({
			result: await controller.pair(requireNonEmptyString(payload, "phrase", "federation.pair")),
		}),
		"federation.accept": async (payload) => ({
			result: await controller.accept(requireNonEmptyString(payload, "phrase", "federation.accept")),
		}),
		"federation.block": async (payload) => ({
			result: await controller.block(requireNonEmptyString(payload, "phrase", "federation.block")),
		}),
		"federation.unblock": async (payload) => ({
			result: await controller.unblock(requireNonEmptyString(payload, "phrase", "federation.unblock")),
		}),
		"federation.send": async (payload) => ({
			result: await controller.send(
				requireNonEmptyString(payload, "target", "federation.send"),
				requireNonEmptyString(payload, "message", "federation.send"),
			),
		}),
	};
}
