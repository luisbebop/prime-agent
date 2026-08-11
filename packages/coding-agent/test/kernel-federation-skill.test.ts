import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBundledSkillsDir } from "../src/config.js";
import type { PythonSkillRuntimeInfo } from "../src/core/skills.js";
import { IpythonKernelProvisioner } from "../src/core/tools/ipython.js";

function bundledFederationSkill(): PythonSkillRuntimeInfo {
	const packagePath = join(getBundledSkillsDir(), "federation");
	return {
		name: "federation",
		importName: "federation",
		packagePath,
		pyprojectPath: join(packagePath, "pyproject.toml"),
	};
}

describe("federation skill over the kernel host bridge", () => {
	let tempDir: string;
	let provisioner: IpythonKernelProvisioner | undefined;

	beforeEach(() => {
		tempDir = join(tmpdir(), `prime-federation-skill-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(tempDir, { recursive: true });
	});

	afterEach(async () => {
		await provisioner?.dispose();
		provisioner = undefined;
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("round-trips all operations without exposing sender identity", async () => {
		const requests: Array<{ type: string; payload: Record<string, unknown> }> = [];
		const record = (type: string, payload: Record<string, unknown>, result: unknown) => {
			requests.push({ type, payload });
			return Promise.resolve({ result });
		};
		provisioner = new IpythonKernelProvisioner(tempDir, {
			pythonSkills: [bundledFederationSkill()],
			hostHandlers: {
				"federation.status": async (payload) =>
					record("federation.status", payload, {
						enabled: true,
						relayUrl: "wss://relay.example",
						connected: true,
						phrase: "prime-transcends-cosmos",
						peers: [],
					}),
				"federation.peers": async (payload) =>
					record("federation.peers", payload, {
						peers: [
							{
								phrase: "caroline-defies-eternity",
								pubkey: "key",
								status: "paired",
								updatedAt: "2026-08-11T00:00:00.000Z",
							},
						],
					}),
				"federation.pair": async (payload) =>
					record("federation.pair", payload, { status: "requested", phrase: payload.phrase }),
				"federation.accept": async (payload) =>
					record("federation.accept", payload, { status: "paired", phrase: payload.phrase }),
				"federation.block": async (payload) =>
					record("federation.block", payload, { status: "blocked", phrase: payload.phrase }),
				"federation.unblock": async (payload) =>
					record("federation.unblock", payload, { status: "unblocked", phrase: payload.phrase }),
				"federation.send": async (payload) =>
					record("federation.send", payload, {
						id: "fed-message",
						source: "agent_message",
						target: { activeSessionId: payload.target, sessionName: payload.target },
						message: payload.message,
						deliveryStatus: "delivered",
						deliveredAt: "2026-08-11T00:00:00.000Z",
					}),
			},
		});

		const manager = await provisioner.ensure();
		const result = await manager.execute(`
import json
state = await federation.status()
peer_rows = await federation.peers()
pair_result = await federation.pair("caroline-defies-eternity")
accept_result = await federation.accept("caroline-defies-eternity")
block_result = await federation.block("caroline-defies-eternity")
unblock_result = await federation.unblock("caroline-defies-eternity")
receipt = await federation.send("caroline-defies-eternity/researcher", "hello remotely")
print(json.dumps({
    "state": state,
    "peers": peer_rows,
    "pair": pair_result,
    "accept": accept_result,
    "block": block_result,
    "unblock": unblock_result,
    "receipt": receipt,
}, sort_keys=True))
`);

		expect(result.status).toBe("ok");
		const output = JSON.parse(result.stdout.trim());
		expect(output.state).toMatchObject({ phrase: "prime-transcends-cosmos", connected: true });
		expect(output.peers).toMatchObject([{ phrase: "caroline-defies-eternity", status: "paired" }]);
		expect(output.accept).toEqual({ status: "paired", phrase: "caroline-defies-eternity" });
		expect(output.receipt).toMatchObject({ deliveryStatus: "delivered", message: "hello remotely" });
		expect(requests.map((request) => request.type)).toEqual([
			"federation.status",
			"federation.peers",
			"federation.pair",
			"federation.accept",
			"federation.block",
			"federation.unblock",
			"federation.send",
		]);
		for (const request of requests) {
			expect(request.payload).not.toHaveProperty("from");
			expect(request.payload).not.toHaveProperty("fromAgent");
		}
	});

	it("rejects empty inputs before opening a host request", async () => {
		provisioner = new IpythonKernelProvisioner(tempDir, {
			pythonSkills: [bundledFederationSkill()],
			hostHandlers: {},
		});
		const manager = await provisioner.ensure();
		const result = await manager.execute(`await federation.pair("   ")`);
		expect(result.status).toBe("error");
		expect((result.error as { evalue?: string } | undefined)?.evalue).toContain("phrase must not be empty");
	});
});
