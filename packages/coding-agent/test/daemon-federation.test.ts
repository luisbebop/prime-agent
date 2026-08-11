import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FederationService, generateFederationPhrase } from "../src/modes/daemon/daemon-federation.js";

describe("federation phrase generator", () => {
	it("generates memorable three-part metamorphosis-themed addresses", () => {
		const phrases = Array.from({ length: 512 }, () => generateFederationPhrase());
		for (const phrase of phrases) {
			expect(phrase).toMatch(/^[a-z]+-[a-z]+-[a-z]+$/);
		}
		// 884,736 possible combinations. This loose floor catches a broken or
		// accidentally deterministic generator without making the test flaky.
		expect(new Set(phrases).size).toBeGreaterThan(400);
	});
});

describe("federation unblock", () => {
	let agentDir: string | undefined;
	afterEach(() => {
		if (agentDir) rmSync(agentDir, { recursive: true, force: true });
		agentDir = undefined;
	});

	function createService(): FederationService {
		agentDir = mkdtempSync(join(tmpdir(), "federation-test-"));
		mkdirSync(join(agentDir, "federation"), { recursive: true });
		return new FederationService({
			agentDir,
			socketPath: join(agentDir, "daemon.sock"),
			relayUrl: "ws://127.0.0.1:1",
			log: () => {},
			deliverLocal: async () => {},
			notifyLocal: async () => {},
		});
	}

	it("rotates legacy vocabulary once and clears phrase-keyed peer trust", () => {
		const service = createService();
		const { publicKey, privateKey } = generateKeyPairSync("ed25519");
		const federationDir = join(agentDir!, "federation");
		writeFileSync(
			join(federationDir, "identity.json"),
			JSON.stringify({
				phrase: "amber-forest-comet",
				publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
				secretKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
				createdAt: "2026-08-11T00:00:00.000Z",
			}),
		);
		writeFileSync(
			join(federationDir, "peers.json"),
			JSON.stringify([{ phrase: "old-peer-phrase", pubkey: "key", status: "paired", updatedAt: "now" }]),
		);
		(service as unknown as { loadOrCreateIdentity(): void }).loadOrCreateIdentity();
		const identity = JSON.parse(readFileSync(join(federationDir, "identity.json"), "utf8")) as {
			phrase: string;
			phraseVersion: number;
		};
		expect(identity.phrase).toMatch(/^[a-z]+-[a-z]+-[a-z]+$/);
		expect(identity.phrase).not.toBe("amber-forest-comet");
		expect(identity.phraseVersion).toBe(2);
		expect(JSON.parse(readFileSync(join(federationDir, "peers.json"), "utf8"))).toEqual([]);
	});

	it("drops a blocked peer so it can pair again, and rejects non-blocked peers", () => {
		const service = createService();
		service.block("alpha-bravo-charlie");
		expect(service.unblock("alpha-bravo-charlie")).toEqual({
			status: "unblocked",
			phrase: "alpha-bravo-charlie",
		});
		const peers = JSON.parse(readFileSync(join(agentDir!, "federation", "peers.json"), "utf8")) as {
			phrase: string;
		}[];
		expect(peers.some((peer) => peer.phrase === "alpha-bravo-charlie")).toBe(false);
		expect(() => service.unblock("alpha-bravo-charlie")).toThrow(/not blocked/);
	});
});
