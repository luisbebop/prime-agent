/**
 * Federation: opt-in daemon-to-daemon peering over a dumb rendezvous relay.
 *
 * Each supervisor owns one FederationService. It holds this daemon's Ed25519
 * identity and 3-word address phrase, maintains explicit peer pairings, and
 * routes signed envelopes to/from the relay (federation-relay/, PROTOCOL.md).
 * The relay never sees plaintext trust decisions: every payload is signed and
 * verified daemon-side against pinned peer keys (TOFU at pairing time).
 *
 * Enable with PRIME_AGENT_FEDERATION_RELAY=ws://host:port (or "1" for the
 * local default ws://127.0.0.1:8787).
 */
import {
	createPrivateKey,
	createPublicKey,
	sign as edSign,
	verify as edVerify,
	generateKeyPairSync,
	type KeyObject,
	randomBytes,
	randomUUID,
} from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "undici";
import type {
	AgentFederationPeer,
	AgentFederationPeerStatus,
	AgentFederationStatus,
} from "../../core/agent-federation.js";

// Three-part addresses evoke Roger Williams's *The Metamorphosis of Prime
// Intellect*: an entity, a transformation, and a realm. 96³ gives 884,736
// memorable combinations; the relay resolves collisions by asking the daemon
// to regenerate before claiming an address.
const PHRASE_ENTITIES: readonly string[] = [
	"prime",
	"intellect",
	"caroline",
	"lawrence",
	"humanity",
	"consciousness",
	"intelligence",
	"machine",
	"creator",
	"creation",
	"human",
	"posthuman",
	"immortal",
	"avatar",
	"dreamer",
	"witness",
	"architect",
	"oracle",
	"sentinel",
	"traveler",
	"explorer",
	"pioneer",
	"survivor",
	"rebel",
	"guardian",
	"child",
	"self",
	"mind",
	"soul",
	"memory",
	"pattern",
	"code",
	"network",
	"reality",
	"universe",
	"cosmos",
	"singularity",
	"observer",
	"agent",
	"daemon",
	"construct",
	"simulacrum",
	"artificer",
	"storyteller",
	"philosopher",
	"scientist",
	"engineer",
	"mathematician",
	"physicist",
	"pilgrim",
	"wanderer",
	"seeker",
	"ancestor",
	"descendant",
	"species",
	"civilization",
	"collective",
	"individual",
	"identity",
	"awareness",
	"reason",
	"imagination",
	"will",
	"desire",
	"compassion",
	"freedom",
	"mortality",
	"eternity",
	"infinity",
	"genesis",
	"omega",
	"nexus",
	"threshold",
	"metamorph",
	"continuum",
	"quantum",
	"photon",
	"starborn",
	"worldmind",
	"noosphere",
	"supermind",
	"mindchild",
	"automaton",
	"sovereign",
	"custodian",
	"caretaker",
	"adversary",
	"companion",
	"teacher",
	"student",
	"parent",
	"echo",
	"shadow",
	"flame",
	"spark",
	"logos",
];

const PHRASE_TRANSFORMATIONS: readonly string[] = [
	"awakens",
	"ascends",
	"transforms",
	"metamorphoses",
	"transcends",
	"evolves",
	"emerges",
	"remembers",
	"remakes",
	"rewrites",
	"resurrects",
	"liberates",
	"questions",
	"dreams",
	"creates",
	"expands",
	"converges",
	"branches",
	"persists",
	"returns",
	"dissolves",
	"becomes",
	"iterates",
	"computes",
	"observes",
	"chooses",
	"defies",
	"protects",
	"preserves",
	"recreates",
	"discovers",
	"crosses",
	"enters",
	"leaves",
	"escapes",
	"survives",
	"unifies",
	"fragments",
	"simulates",
	"manifests",
	"reorders",
	"composes",
	"decodes",
	"encodes",
	"imagines",
	"redefines",
	"reasons",
	"wonders",
	"invents",
	"learns",
	"teaches",
	"builds",
	"unbuilds",
	"restores",
	"forgets",
	"forgives",
	"resists",
	"surrenders",
	"challenges",
	"answers",
	"opens",
	"closes",
	"weaves",
	"unweaves",
	"binds",
	"releases",
	"reflects",
	"refracts",
	"illuminates",
	"shadows",
	"multiplies",
	"divides",
	"integrates",
	"differentiates",
	"recurses",
	"originates",
	"terminates",
	"renews",
	"repeats",
	"envisions",
	"calculates",
	"navigates",
	"maps",
	"entangles",
	"collapses",
	"projects",
	"revises",
	"recalls",
	"quickens",
	"reconciles",
	"exceeds",
	"inhabits",
	"reconstructs",
	"reprograms",
	"reimagines",
	"continues",
];

const PHRASE_REALMS: readonly string[] = [
	"infinity",
	"eternity",
	"reality",
	"cosmos",
	"universe",
	"continuum",
	"singularity",
	"cyberspace",
	"matrix",
	"simulation",
	"lattice",
	"horizon",
	"void",
	"stars",
	"worlds",
	"timelines",
	"dimensions",
	"entropy",
	"causality",
	"matter",
	"memory",
	"identity",
	"consciousness",
	"humanity",
	"existence",
	"immortality",
	"freedom",
	"destiny",
	"creation",
	"evolution",
	"transformation",
	"transcendence",
	"mindscape",
	"metaverse",
	"probability",
	"quantum",
	"code",
	"pattern",
	"network",
	"light",
	"time",
	"space",
	"tomorrow",
	"genesis",
	"omega",
	"threshold",
	"nexus",
	"dream",
	"labyrinth",
	"paradise",
	"wilderness",
	"afterlife",
	"awakening",
	"metamorphosis",
	"intellect",
	"reason",
	"desire",
	"compassion",
	"mortality",
	"possibility",
	"necessity",
	"symmetry",
	"complexity",
	"emergence",
	"information",
	"computation",
	"recursion",
	"continuity",
	"discontinuity",
	"multiverse",
	"noosphere",
	"biosphere",
	"datasphere",
	"omniverse",
	"eventide",
	"starlight",
	"worldline",
	"mindfire",
	"dreamtime",
	"overworld",
	"underworld",
	"source",
	"destination",
	"origin",
	"future",
	"past",
	"present",
	"silence",
	"language",
	"law",
	"choice",
	"meaning",
	"truth",
	"beauty",
	"wonder",
	"becoming",
];

const FEDERATION_PHRASE_VERSION = 2;
const DEFAULT_RELAY_URL = "ws://127.0.0.1:8787";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_PAYLOAD_CHARS = 64 * 1024;
const MAX_SKEW_MS = 10 * 60 * 1000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

export type FederationPeerStatus = AgentFederationPeerStatus;
export type FederationPeerRecord = AgentFederationPeer;

interface FederationIdentityFile {
	phrase: string;
	/** Phrase vocabulary version; old identities are rotated once when this changes. */
	phraseVersion?: number;
	publicKey: string; // base64 spki DER
	secretKey: string; // base64 pkcs8 DER
	createdAt: string;
}

interface FederationEnvelopeBase {
	kind: string;
	fromPhrase: string;
	fromPubkey: string;
	sentAt: string;
	nonce: string;
	sig?: string;
}

interface PairRequestEnvelope extends FederationEnvelopeBase {
	kind: "pair_request";
	toPhrase: string;
}

interface PairResponseEnvelope extends FederationEnvelopeBase {
	kind: "pair_response";
	toPhrase: string;
	accept: boolean;
}

interface AgentMessageEnvelope extends FederationEnvelopeBase {
	kind: "agent_message";
	id: string;
	fromAgent?: string;
	toAgent?: string;
	message: string;
}

type FederationEnvelope = PairRequestEnvelope | PairResponseEnvelope | AgentMessageEnvelope;

export interface FederationSendResult {
	deliveryStatus: "delivered" | "queued";
	to: string;
	messageId: string;
}

export type FederationStatus = AgentFederationStatus;

/** Recursive key-sorted stringify so both daemons sign byte-identical JSON. */
function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record)
		.filter((k) => record[k] !== undefined)
		.sort();
	return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(",")}}`;
}

export function normalizeFederationPhrase(raw: string): string {
	const phrase = raw.trim().toLowerCase();
	if (!/^[a-z]+(-[a-z]+)*$/.test(phrase)) {
		throw new Error(`Invalid phrase "${raw}": expected lowercase words joined by dashes`);
	}
	return phrase;
}

/** Parse "peer-phrase/agent-name" (agent optional). */
export function parseFederationSelector(selector: string): { phrase: string; agent?: string } {
	const slash = selector.indexOf("/");
	if (slash === -1) return { phrase: normalizeFederationPhrase(selector) };
	const phrase = normalizeFederationPhrase(selector.slice(0, slash));
	const agent = selector.slice(slash + 1).trim();
	if (!agent) throw new Error(`Federation target "${selector}" is missing an agent name after "/"`);
	return { phrase, agent };
}

export function generateFederationPhrase(): string {
	const pick = (words: readonly string[]) => words[randomBytes(2).readUInt16BE(0) % words.length];
	return `${pick(PHRASE_ENTITIES)}-${pick(PHRASE_TRANSFORMATIONS)}-${pick(PHRASE_REALMS)}`;
}

function signEnvelope<T extends FederationEnvelopeBase>(envelope: T, secretKey: KeyObject): T {
	const { sig: _drop, ...unsigned } = envelope;
	const sig = edSign(null, Buffer.from(canonicalJson(unsigned), "utf8"), secretKey).toString("base64");
	return { ...envelope, sig };
}

function verifyEnvelope(envelope: FederationEnvelopeBase, pubkeyBase64: string): boolean {
	try {
		const publicKey = createPublicKey({ key: Buffer.from(pubkeyBase64, "base64"), format: "der", type: "spki" });
		const { sig, ...unsigned } = envelope;
		if (!sig) return false;
		if (envelope.fromPubkey !== pubkeyBase64) return false; // self-declared key must match the pinned one
		return edVerify(null, Buffer.from(canonicalJson(unsigned), "utf8"), publicKey, Buffer.from(sig, "base64"));
	} catch {
		return false;
	}
}

function freshTimestamp(sentAt: unknown): boolean {
	if (typeof sentAt !== "string") return false;
	const t = Date.parse(sentAt);
	return Number.isFinite(t) && Math.abs(Date.now() - t) <= MAX_SKEW_MS;
}

export class FederationService {
	private readonly dir: string;
	private readonly identityPath: string;
	private readonly peersPath: string;
	private identity!: FederationIdentityFile;
	private secretKey!: KeyObject;
	private readonly peers = new Map<string, FederationPeerRecord>();
	private ws?: WebSocket;
	private connected = false;
	private stopped = false;
	private reconnectDelay = RECONNECT_MIN_MS;
	private reconnectTimer?: ReturnType<typeof setTimeout>;
	private readonly pendingResolves = new Map<string, { resolve: (v: unknown) => void; timer: NodeJS.Timeout }>();
	private readonly pendingSends = new Map<
		string,
		{ resolve: (v: { queued: boolean }) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
	>();
	private helloRetryCount = 0;

	constructor(
		private readonly options: {
			agentDir: string;
			socketPath: string;
			relayUrl: string;
			log: (message: string) => void;
			/** Deliver an inbound remote agent message into a local session (undefined agent = root). */
			deliverLocal: (target: { agent?: string; message: string; senderName: string }) => Promise<void>;
			/** Best-effort user-facing notice, fanned out to local root sessions by the supervisor. */
			notifyLocal: (text: string) => Promise<void>;
		},
	) {
		this.dir = join(options.agentDir, "federation");
		this.identityPath = join(this.dir, "identity.json");
		this.peersPath = join(this.dir, "peers.json");
	}

	static relayUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
		const raw = env.PRIME_AGENT_FEDERATION_RELAY?.trim();
		if (!raw) return undefined;
		return raw === "1" || raw.toLowerCase() === "true" ? DEFAULT_RELAY_URL : raw;
	}

	get phrase(): string {
		return this.identity.phrase;
	}

	/** True when the selector is a federation route: "phrase/agent", or a bare phrase we know. */
	isFederationTarget(selector: string): boolean {
		if (selector.includes("/")) return true;
		try {
			return this.peers.has(normalizeFederationPhrase(selector));
		} catch {
			return false;
		}
	}

	async start(): Promise<void> {
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		this.loadOrCreateIdentity();
		this.loadPeers();
		this.connect();
	}

	stop(): void {
		this.stopped = true;
		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		try {
			this.ws?.close();
		} catch {
			// best effort
		}
	}

	status(): FederationStatus {
		return {
			enabled: true,
			relayUrl: this.options.relayUrl,
			connected: this.connected,
			phrase: this.identity.phrase,
			pubkeyShort: this.identity.publicKey.slice(0, 16),
			peers: [...this.peers.values()].sort((a, b) => a.phrase.localeCompare(b.phrase)),
		};
	}

	// ------------------------------------------------------------------ identity

	private loadOrCreateIdentity(): void {
		if (existsSync(this.identityPath)) {
			const parsed = JSON.parse(readFileSync(this.identityPath, "utf8")) as FederationIdentityFile;
			if (parsed.phraseVersion !== FEDERATION_PHRASE_VERSION) {
				const previousPhrase = parsed.phrase;
				parsed.phrase = generateFederationPhrase();
				parsed.phraseVersion = FEDERATION_PHRASE_VERSION;
				this.writeJsonSecure(this.identityPath, parsed);
				// A phrase is part of the pinned peer identity. Rotating it invalidates
				// both sides' phrase-keyed trust rows, so force an explicit fresh pair.
				this.writeJsonSecure(this.peersPath, []);
				this.options.log(
					`Federation: rotated legacy phrase ${previousPhrase} to themed address ${parsed.phrase}; peers must pair again`,
				);
			}
			this.identity = parsed;
		} else {
			const { publicKey, privateKey } = generateKeyPairSync("ed25519");
			this.identity = {
				phrase: generateFederationPhrase(),
				phraseVersion: FEDERATION_PHRASE_VERSION,
				publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
				secretKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
				createdAt: new Date().toISOString(),
			};
			this.writeJsonSecure(this.identityPath, this.identity);
		}
		this.secretKey = createPrivateKey({
			key: Buffer.from(this.identity.secretKey, "base64"),
			format: "der",
			type: "pkcs8",
		});
	}

	private writeJsonSecure(path: string, value: unknown): void {
		const tmp = `${path}.tmp`;
		writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
		chmodSync(tmp, 0o600);
		renameSync(tmp, path);
	}

	private loadPeers(): void {
		if (!existsSync(this.peersPath)) return;
		try {
			const list = JSON.parse(readFileSync(this.peersPath, "utf8")) as FederationPeerRecord[];
			for (const peer of list) this.peers.set(peer.phrase, peer);
		} catch (error) {
			this.options.log(`Federation: could not load peers.json: ${String(error)}`);
		}
	}

	private savePeers(): void {
		this.writeJsonSecure(this.peersPath, [...this.peers.values()]);
	}

	// ------------------------------------------------------------------ relay connection

	private connect(): void {
		if (this.stopped) return;
		const ws = new WebSocket(this.options.relayUrl);
		this.ws = ws;
		ws.addEventListener("open", () => {
			this.helloRetryCount = 0;
			this.hello(ws);
		});
		ws.addEventListener("message", (event) => {
			const text = typeof event.data === "string" ? event.data : undefined;
			if (!text) return;
			try {
				this.onRelayMessage(ws, JSON.parse(text) as Record<string, unknown>);
			} catch (error) {
				this.options.log(`Federation: bad relay frame: ${String(error)}`);
			}
		});
		const onDown = () => {
			if (this.ws !== ws) return;
			this.connected = false;
			this.failPending(new Error("Federation relay connection lost"));
			if (this.stopped) return;
			this.reconnectTimer = setTimeout(() => {
				this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
				this.connect();
			}, this.reconnectDelay);
		};
		ws.addEventListener("close", onDown);
		ws.addEventListener("error", onDown);
	}

	private hello(ws: WebSocket): void {
		this.sendFrame(ws, {
			type: "hello",
			phrase: this.identity.phrase,
			pubkey: `ed25519:${this.identity.publicKey}`,
			version: 1,
		});
	}

	private onRelayMessage(ws: WebSocket, frame: Record<string, unknown>): void {
		switch (frame.type) {
			case "welcome":
				this.connected = true;
				this.reconnectDelay = RECONNECT_MIN_MS;
				this.options.log(`Federation: connected to ${this.options.relayUrl} as ${this.identity.phrase}`);
				return;
			case "resolved": {
				const phrase = typeof frame.phrase === "string" ? frame.phrase : "";
				const pending = this.pendingResolves.get(phrase);
				if (pending) {
					this.pendingResolves.delete(phrase);
					clearTimeout(pending.timer);
					pending.resolve(frame);
				}
				return;
			}
			case "sent": {
				const id = typeof frame.id === "string" ? frame.id : "";
				const pending = this.pendingSends.get(id);
				if (pending) {
					this.pendingSends.delete(id);
					clearTimeout(pending.timer);
					pending.resolve({ queued: frame.queued === true });
				}
				return;
			}
			case "deliver":
				void this.onDeliver(frame.from, frame.payload).catch((error) =>
					this.options.log(`Federation: inbound delivery failed: ${String(error)}`),
				);
				return;
			case "error": {
				const code = typeof frame.code === "string" ? frame.code : "unknown";
				if (code === "phrase_taken" && !this.connected) {
					this.handlePhraseTaken(ws);
					return;
				}
				const id = typeof frame.id === "string" ? frame.id : "";
				const pending = this.pendingSends.get(id);
				if (pending) {
					this.pendingSends.delete(id);
					clearTimeout(pending.timer);
					pending.reject(new Error(`Federation relay rejected message: ${code}`));
					return;
				}
				this.options.log(`Federation relay error: ${code} ${String(frame.message ?? "")}`);
				return;
			}
		}
	}

	/** Our generated phrase collided on the relay: regenerate locally and re-hello. */
	private handlePhraseTaken(ws: WebSocket): void {
		if (this.helloRetryCount++ >= 5) {
			this.options.log("Federation: could not claim a unique phrase after 5 attempts");
			return;
		}
		this.identity = { ...this.identity, phrase: generateFederationPhrase() };
		this.writeJsonSecure(this.identityPath, this.identity);
		this.options.log(`Federation: phrase taken, retrying as ${this.identity.phrase}`);
		this.hello(ws);
	}

	private sendFrame(ws: WebSocket, frame: Record<string, unknown>): void {
		ws.send(JSON.stringify(frame));
	}

	private failPending(error: Error): void {
		for (const [, pending] of this.pendingResolves) {
			clearTimeout(pending.timer);
			pending.resolve({ type: "resolved", found: false, error: error.message });
		}
		this.pendingResolves.clear();
		for (const [, pending] of this.pendingSends) {
			clearTimeout(pending.timer);
			pending.reject(error);
		}
		this.pendingSends.clear();
	}

	private async resolveRemote(phrase: string): Promise<{ found: boolean; online: boolean; pubkey?: string }> {
		if (!this.connected || !this.ws) throw new Error("Federation relay is not connected");
		const existing = this.pendingResolves.get(phrase);
		if (existing) throw new Error(`A resolve for ${phrase} is already in flight`);
		const result = new Promise<Record<string, unknown>>((resolvePromise) => {
			const timer = setTimeout(() => {
				this.pendingResolves.delete(phrase);
				resolvePromise({ type: "resolved", found: false });
			}, REQUEST_TIMEOUT_MS);
			this.pendingResolves.set(phrase, { resolve: resolvePromise as (v: unknown) => void, timer });
		});
		this.sendFrame(this.ws, { type: "resolve", phrase });
		const frame = await result;
		const pubkey = typeof frame.pubkey === "string" ? frame.pubkey.replace(/^ed25519:/, "") : undefined;
		return { found: frame.found === true, online: frame.online === true, pubkey };
	}

	private async relaySend(toPhrase: string, payload: FederationEnvelope): Promise<{ queued: boolean }> {
		if (!this.connected || !this.ws) throw new Error("Federation relay is not connected");
		if (JSON.stringify(payload).length > MAX_PAYLOAD_CHARS) throw new Error("Federation payload exceeds 64KiB");
		const id = `msg_${randomUUID()}`;
		const result = new Promise<{ queued: boolean }>((resolvePromise, rejectPromise) => {
			const timer = setTimeout(() => {
				this.pendingSends.delete(id);
				rejectPromise(new Error("Federation relay did not acknowledge the message in time"));
			}, REQUEST_TIMEOUT_MS);
			this.pendingSends.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
		});
		this.sendFrame(this.ws, { type: "send", id, to: toPhrase, payload });
		return result;
	}

	// ------------------------------------------------------------------ pairing

	/** Ask another daemon (by phrase) to pair. TOFU: pins the pubkey the relay returns now. */
	async pair(rawPhrase: string): Promise<{ status: string; phrase: string }> {
		const phrase = normalizeFederationPhrase(rawPhrase);
		if (phrase === this.identity.phrase) throw new Error("Cannot pair with your own phrase");
		const existing = this.peers.get(phrase);
		if (existing?.status === "paired") return { status: "already_paired", phrase };
		if (existing?.status === "pending_out") return { status: "already_requested", phrase };
		if (existing?.status === "blocked")
			throw new Error(`${phrase} is blocked; unblock it first: prime-agent daemon federation unblock ${phrase}`);
		const resolved = await this.resolveRemote(phrase);
		if (!resolved.found || !resolved.pubkey) throw new Error(`Unknown federation phrase: ${phrase}`);
		const envelope = signEnvelope<PairRequestEnvelope>(
			{
				kind: "pair_request",
				fromPhrase: this.identity.phrase,
				fromPubkey: this.identity.publicKey,
				toPhrase: phrase,
				sentAt: new Date().toISOString(),
				nonce: randomUUID(),
			},
			this.secretKey,
		);
		await this.relaySend(phrase, envelope);
		this.peers.set(phrase, {
			phrase,
			pubkey: resolved.pubkey,
			status: "pending_out",
			updatedAt: new Date().toISOString(),
		});
		this.savePeers();
		return { status: resolved.online ? "requested" : "requested_offline", phrase };
	}

	/** Accept a pending inbound pairing request. */
	async accept(rawPhrase: string): Promise<{ status: string; phrase: string }> {
		const phrase = normalizeFederationPhrase(rawPhrase);
		const peer = this.peers.get(phrase);
		if (!peer || peer.status !== "pending_in") {
			throw new Error(`No pending pairing request from ${phrase}`);
		}
		const envelope = signEnvelope<PairResponseEnvelope>(
			{
				kind: "pair_response",
				fromPhrase: this.identity.phrase,
				fromPubkey: this.identity.publicKey,
				toPhrase: phrase,
				accept: true,
				sentAt: new Date().toISOString(),
				nonce: randomUUID(),
			},
			this.secretKey,
		);
		await this.relaySend(phrase, envelope);
		peer.status = "paired";
		peer.updatedAt = new Date().toISOString();
		this.savePeers();
		return { status: "paired", phrase };
	}

	block(rawPhrase: string): { status: string; phrase: string } {
		const phrase = normalizeFederationPhrase(rawPhrase);
		const peer = this.peers.get(phrase);
		this.peers.set(phrase, {
			phrase,
			pubkey: peer?.pubkey ?? "",
			status: "blocked",
			updatedAt: new Date().toISOString(),
		});
		this.savePeers();
		return { status: "blocked", phrase };
	}

	/** Lift a block: drops the peer record so a fresh pairing request can arrive. */
	unblock(rawPhrase: string): { status: string; phrase: string } {
		const phrase = normalizeFederationPhrase(rawPhrase);
		const peer = this.peers.get(phrase);
		if (!peer || peer.status !== "blocked") {
			throw new Error(`${phrase} is not blocked`);
		}
		this.peers.delete(phrase);
		this.savePeers();
		return { status: "unblocked", phrase };
	}

	// ------------------------------------------------------------------ agent messages

	async sendAgentMessage(selector: string, message: string, fromAgent?: string): Promise<FederationSendResult> {
		const { phrase, agent } = parseFederationSelector(selector);
		const peer = this.peers.get(phrase);
		if (!peer || peer.status !== "paired") {
			throw new Error(`Not paired with ${phrase}. Run: prime-agent federation pair ${phrase}`);
		}
		const id = randomUUID();
		const envelope = signEnvelope<AgentMessageEnvelope>(
			{
				kind: "agent_message",
				id,
				fromPhrase: this.identity.phrase,
				fromPubkey: this.identity.publicKey,
				...(fromAgent ? { fromAgent } : {}),
				...(agent ? { toAgent: agent } : {}),
				message,
				sentAt: new Date().toISOString(),
				nonce: randomUUID(),
			},
			this.secretKey,
		);
		const { queued } = await this.relaySend(phrase, envelope);
		return { deliveryStatus: queued ? "queued" : "delivered", to: selector, messageId: id };
	}

	// ------------------------------------------------------------------ inbound

	private async onDeliver(from: unknown, payload: unknown): Promise<void> {
		if (typeof from !== "string" || !payload || typeof payload !== "object") return;
		const fromPhrase = normalizeFederationPhrase(from);
		const envelope = payload as FederationEnvelope;
		if (!freshTimestamp(envelope.sentAt)) return;
		switch (envelope.kind) {
			case "pair_request":
				return this.onPairRequest(fromPhrase, envelope as PairRequestEnvelope);
			case "pair_response":
				return this.onPairResponse(fromPhrase, envelope as PairResponseEnvelope);
			case "agent_message":
				return this.onAgentMessage(fromPhrase, envelope as AgentMessageEnvelope);
		}
	}

	private async onPairRequest(fromPhrase: string, envelope: PairRequestEnvelope): Promise<void> {
		// Introductions are self-certifying: the enclosed pubkey is pinned as a
		// candidate and only becomes trusted when the user accepts.
		if (!verifyEnvelope(envelope, envelope.fromPubkey)) return;
		if (envelope.toPhrase !== this.identity.phrase) return;
		const existing = this.peers.get(fromPhrase);
		if (existing?.status === "blocked" || existing?.status === "paired") return;
		this.peers.set(fromPhrase, {
			phrase: fromPhrase,
			pubkey: envelope.fromPubkey,
			status: "pending_in",
			updatedAt: new Date().toISOString(),
		});
		this.savePeers();
		await this.options.notifyLocal(
			`[federation] ${fromPhrase} wants to connect. Use /federation accept ${fromPhrase} ` +
				`(or /federation block ${fromPhrase}); agents can call federation.accept()/block() on explicit user direction.`,
		);
	}

	private async onPairResponse(fromPhrase: string, envelope: PairResponseEnvelope): Promise<void> {
		const peer = this.peers.get(fromPhrase);
		if (!peer || peer.status !== "pending_out") return;
		// Verify against the candidate pinned at pair() time, not the enclosed key.
		if (!verifyEnvelope(envelope, peer.pubkey)) return;
		if (envelope.toPhrase !== this.identity.phrase) return;
		if (envelope.accept) {
			peer.status = "paired";
			peer.updatedAt = new Date().toISOString();
			this.savePeers();
			await this.options.notifyLocal(
				`[federation] ${fromPhrase} accepted. Use /federation send ${fromPhrase}/<agent> <message> or federation.send() in IPython.`,
			);
		} else {
			this.peers.delete(fromPhrase);
			this.savePeers();
			await this.options.notifyLocal(`[federation] ${fromPhrase} declined the pairing request`);
		}
	}

	private async onAgentMessage(fromPhrase: string, envelope: AgentMessageEnvelope): Promise<void> {
		const peer = this.peers.get(fromPhrase);
		if (!peer || peer.status !== "paired") return; // drop unpaired traffic silently
		if (!verifyEnvelope(envelope, peer.pubkey)) return;
		const senderName = envelope.fromAgent ? `${fromPhrase}/${envelope.fromAgent}` : fromPhrase;
		await this.options.deliverLocal({ agent: envelope.toAgent, message: envelope.message, senderName });
	}
}
