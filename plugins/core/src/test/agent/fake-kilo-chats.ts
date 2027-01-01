import type { ChatInfo, KiloEvent } from "../../main/agent/conversations/activity";
import type {
	ChatCommandParams,
	ChatPromptParams,
	CreateChatParams,
	KiloChatClient,
	RawAgentCatalog,
	SessionDetail,
	SessionMessageEntry,
	StructuredPromptParams,
	WakeupCount,
} from "../../main/agent/conversations/kilo-chat-client";
import type { PendingRequest } from "../../main/agent/conversations/store";
import type { InspectedAgent, PermissionRequest, PermissionRule } from "../../contracts";

export interface Write {
	readonly call: string;
	readonly directory: string;
	readonly args: readonly unknown[];
}

/** The Kilo server's chats: what kilo.core can list, change and hear about, recorded. */
export class FakeKiloChats implements KiloChatClient {
	chats: ChatInfo[] = [];
	statusMap: Record<string, { type: string }> = {};
	permissions: PendingRequest[] = [];
	questions: PendingRequest[] = [];
	/** Per directory, overriding the defaults above. */
	byDirectory: Record<
		string,
		{ statuses?: Record<string, { type: string }>; permissions?: PendingRequest[] }
	> = {};
	failList = false;
	failWrites = false;
	/** Calls (as recorded in `writes`, or `getPermission`) that fail with "offline". */
	readonly failing = new Set<string>();
	/** The server makes the fork, but its reply never arrives. */
	loseForkReply = false;
	/** Forks are made without announcing `session.created` (as when the stream drops with the reply). */
	quietForks = false;
	/** Each chat's stored permission rules. */
	permissionsById: Record<string, readonly PermissionRule[]> = {};
	/** Resolved agents returned by `listAgents` (default and per-directory). */
	agents: InspectedAgent[] = [];
	agentsByDirectory: Record<string, InspectedAgent[]> = {};
	/** Effective config returned by `getConfig` (default and per-directory). */
	config: Record<string, unknown> = {};
	configByDirectory: Record<string, Record<string, unknown>> = {};
	/** Per-session detailed records overriding `this.chats` for `sessionSummary`. */
	sessionDetailsById: Record<string, SessionDetail> = {};
	/** Per-session message entries returned by `sessionMessages`. */
	sessionMessagesById: Record<string, readonly SessionMessageEntry[]> = {};
	/** Per-session child lists overriding parentId lookup for `sessionChildren`. */
	sessionChildrenById: Record<string, readonly SessionDetail[]> = {};
	/** Session ids simulated as deleted (404) on the server even if listed in `Chats`. */
	readonly deletedSessionIds = new Set<string>();
	/** Default and per-directory raw catalog fixtures for `catalog`. */
	catalogData: RawAgentCatalog = { skills: [], commands: [], agents: [], mcp: {} };
	catalogByDirectory: Record<string, RawAgentCatalog> = {};
	readonly writes: Write[] = [];
	readonly reads: string[] = [];
	/** Settle HTTP separately from push(session.drained), including failures arriving after abort. */
	readonly drainRequests: {
		readonly directory: string;
		readonly id: string;
		readonly token: string;
		readonly signal: AbortSignal;
		readonly resolve: () => void;
		readonly reject: (error: unknown) => void;
	}[] = [];
	listCalls = 0;
	subscriptions = 0;
	#pending: (KiloEvent | "end")[] = [];
	#wake: (() => void) | undefined;
	#created = 0;
	#forked = 0;
	readonly #gates = new Map<string, Promise<void>>();

	async listChats() {
		this.listCalls += 1;
		if (this.failList) throw new Error("list failed");
		return [...this.chats];
	}
	async getChat(id: string) {
		this.reads.push(`get ${id}`);
		return this.chats.find((chat) => chat.id === id);
	}
	async statuses(directory?: string) {
		this.reads.push(`statuses ${directory ?? "-"}`);
		return directory ? (this.byDirectory[directory]?.statuses ?? {}) : this.statusMap;
	}
	async pendingPermissions(directory?: string) {
		this.reads.push(`permissions ${directory ?? "-"}`);
		return directory ? (this.byDirectory[directory]?.permissions ?? []) : this.permissions;
	}
	async pendingQuestions(directory?: string) {
		this.reads.push(`questions ${directory ?? "-"}`);
		return directory ? [] : this.questions;
	}
	async wakeups(_directory: string, _signal: AbortSignal): Promise<WakeupCount[]> {
		return [];
	}
	async *events(signal: AbortSignal): AsyncIterable<KiloEvent> {
		this.subscriptions += 1;
		yield { type: "server.connected", properties: {} };
		while (!signal.aborted) {
			const next = this.#pending.shift();
			if (next === "end") return;
			if (next) {
				yield next;
				continue;
			}
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
				signal.addEventListener("abort", () => resolve(), { once: true });
			});
		}
	}
	async createChat(directory: string, params: CreateChatParams) {
		this.#write("create", directory, [params]);
		const info: ChatInfo = {
			id: `ses_new_${++this.#created}`,
			title: params.title ?? "",
			parentId: null,
			directory,
			metadata: params.metadata ?? null,
			createdAt: 500,
			updatedAt: 500,
		};
		this.chats.push(info);
		if (params.permission) this.permissionsById[info.id] = [...params.permission];
		return info;
	}
	async updateChat(directory: string, id: string, patch: object) {
		this.#write("update", directory, [id, patch]);
		await this.#gates.get("update");
	}
	/** Like the server: the stamp is cloned, the rules are not, and `session.created` comes first. */
	async forkChat(directory: string, id: string, messageId: string) {
		this.#write("fork", directory, [id, messageId]);
		const source = this.chats.find((chat) => chat.id === id);
		if (!source) throw new Error(`Session not found: ${id}`);
		const info: ChatInfo = {
			id: `ses_fork_${++this.#forked}`,
			title: `${source.title} (fork #1)`,
			parentId: null,
			directory,
			metadata: structuredClone(source.metadata),
			createdAt: 600,
			updatedAt: 600,
		};
		this.chats.push(info);
		if (!this.quietForks)
			this.push({ type: "session.created", properties: { info: rawChat(info) } });
		await this.#gates.get("fork");
		if (this.loseForkReply) throw new Error("connection reset");
		return info;
	}
	async recordForkHandoff(directory: string, id: string) {
		this.#write("handoff", directory, [id]);
		await this.#gates.get("handoff");
	}
	async getChatPermission(directory: string, id: string) {
		this.reads.push(`permission ${directory} ${id}`);
		if (this.failing.has("getPermission")) throw new Error("offline");
		return this.permissionsById[id] ?? [];
	}
	async listAgents(directory?: string) {
		this.reads.push(`agents ${directory ?? "-"}`);
		if (this.failing.has("listAgents")) throw new Error("offline");
		const list = directory ? (this.agentsByDirectory[directory] ?? this.agents) : this.agents;
		return list.map((agent) => ({
			...agent,
			permission: agent.permission.map((rule) => ({ ...rule })),
		}));
	}
	async getConfig(directory?: string) {
		this.reads.push(`config ${directory ?? "-"}`);
		if (this.failing.has("getConfig")) throw new Error("offline");
		const cfg = directory ? (this.configByDirectory[directory] ?? this.config) : this.config;
		return structuredClone(cfg);
	}
	async sessionSummary(sessionID: string, directory?: string): Promise<SessionDetail | undefined> {
		this.reads.push(`sessionSummary ${sessionID} ${directory ?? "-"}`);
		await this.#gates.get("sessionSummary");
		if (this.failing.has("sessionSummary")) throw new Error("offline");
		if (this.deletedSessionIds.has(sessionID)) return undefined;
		const override = this.sessionDetailsById[sessionID];
		if (override) return structuredClone(override);
		const chat = this.chats.find((entry) => entry.id === sessionID);
		if (!chat) return undefined;
		return chatInfoToSessionDetail(chat);
	}
	async sessionMessages(
		sessionID: string,
		directory?: string,
	): Promise<readonly SessionMessageEntry[] | undefined> {
		this.reads.push(`sessionMessages ${sessionID} ${directory ?? "-"}`);
		await this.#gates.get("sessionMessages");
		if (this.failing.has("sessionMessages")) throw new Error("offline");
		if (this.deletedSessionIds.has(sessionID)) return undefined;
		if (sessionID in this.sessionMessagesById) {
			return structuredClone(this.sessionMessagesById[sessionID]!);
		}
		if (
			sessionID in this.sessionDetailsById ||
			this.chats.some((entry) => entry.id === sessionID)
		) {
			return [];
		}
		return undefined;
	}
	async sessionChildren(
		sessionID: string,
		directory?: string,
	): Promise<readonly SessionDetail[] | undefined> {
		this.reads.push(`sessionChildren ${sessionID} ${directory ?? "-"}`);
		await this.#gates.get("sessionChildren");
		if (this.failing.has("sessionChildren")) throw new Error("offline");
		if (this.deletedSessionIds.has(sessionID)) return undefined;
		if (sessionID in this.sessionChildrenById) {
			return structuredClone(
				this.sessionChildrenById[sessionID]!.filter(
					(child) => !this.deletedSessionIds.has(child.id),
				),
			);
		}
		const fromDetails = Object.values(this.sessionDetailsById).filter(
			(detail) => detail.parentID === sessionID && !this.deletedSessionIds.has(detail.id),
		);
		const seen = new Set(fromDetails.map((detail) => detail.id));
		const fromChats = this.chats
			.filter(
				(chat) =>
					chat.parentId === sessionID && !seen.has(chat.id) && !this.deletedSessionIds.has(chat.id),
			)
			.map(chatInfoToSessionDetail);
		return structuredClone([...fromDetails, ...fromChats]);
	}
	async catalog(directory?: string): Promise<RawAgentCatalog> {
		this.reads.push(`catalog ${directory ?? "-"}`);
		await this.#gates.get("catalog");
		if (this.failing.has("catalog")) throw new Error("offline");
		const data = directory
			? (this.catalogByDirectory[directory] ?? this.catalogData)
			: this.catalogData;
		return structuredClone(data);
	}
	/** Holds `call` (`fork`, `update`, `handoff`) after it is recorded until the returned release runs. */
	hold(call: string): () => void {
		let release = () => {};
		this.#gates.set(
			call,
			new Promise<void>((resolve) => {
				release = () => {
					this.#gates.delete(call);
					resolve();
				};
			}),
		);
		return release;
	}
	async deleteChat(directory: string, id: string) {
		this.#write("delete", directory, [id]);
		this.chats = this.chats.filter((chat) => chat.id !== id);
	}
	/** What `generateBranchName` answers. */
	branchName: string | null = "fix-login";

	async generateBranchName(directory: string, id: string, params: object) {
		this.#write("generateBranchName", directory, [id, params]);
		return this.branchName;
	}
	/** What `promptStructured` answers; a function sees the prompt. */
	structuredAnswer: unknown | ((params: StructuredPromptParams) => unknown) = { message: "Fix it" };
	failPrompt = false;

	async promptStructured(directory: string, id: string, params: StructuredPromptParams) {
		this.#write("promptStructured", directory, [id, params]);
		if (this.failPrompt) throw new Error("model unavailable");
		return typeof this.structuredAnswer === "function"
			? (this.structuredAnswer as (params: StructuredPromptParams) => unknown)(params)
			: this.structuredAnswer;
	}
	async prompt(directory: string, id: string, params: ChatPromptParams) {
		this.#write("prompt", directory, [id, params]);
	}
	async command(directory: string, id: string, params: ChatCommandParams) {
		this.#write("command", directory, [id, params]);
	}
	async abortChat(directory: string, id: string) {
		this.#write("abort", directory, [id]);
	}
	drainChat(directory: string, id: string, token: string, signal: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			this.drainRequests.push({ directory, id, token, signal, resolve, reject });
		});
	}
	/** Full permission requests by directory, for `permissionRequests`. */
	permissionRequestsByDirectory: Record<string, PermissionRequest[]> = {};

	async permissionRequests(directory: string) {
		this.reads.push(`permission requests ${directory}`);
		return this.permissionRequestsByDirectory[directory] ?? [];
	}

	async replyPermission(directory: string, ...args: unknown[]) {
		this.#write("replyPermission", directory, args);
	}
	async replyQuestion(directory: string, ...args: unknown[]) {
		this.#write("replyQuestion", directory, args);
	}
	async rejectQuestion(directory: string, ...args: unknown[]) {
		this.#write("rejectQuestion", directory, args);
	}

	/** The server announces a change. */
	push(event: KiloEvent) {
		this.#pending.push(event);
		this.#wake?.();
	}
	/** The server closes the event stream. */
	end() {
		this.#pending.push("end");
		this.#wake?.();
	}

	#write(call: string, directory: string, args: readonly unknown[]) {
		if (this.failWrites || this.failing.has(call)) throw new Error("offline");
		this.writes.push({ call, directory, args });
	}
}

function chatInfoToSessionDetail(chat: ChatInfo): SessionDetail {
	return {
		id: chat.id,
		title: chat.title,
		directory: chat.directory,
		parentID: chat.parentId,
		metadata: chat.metadata,
		time: {
			created: chat.createdAt,
			updated: chat.updatedAt,
			...(chat.archivedAt !== undefined ? { archived: chat.archivedAt } : {}),
		},
	};
}

/** A chat this app created, as the server lists it. */
export function desktopChat(id: string, overrides: Partial<ChatInfo> = {}): ChatInfo {
	return {
		id,
		title: `Chat ${id}`,
		parentId: null,
		directory: "/projects/app",
		metadata: { "kilo-desktop": { workspaceId: "w1" } },
		createdAt: 100,
		updatedAt: 200,
		...overrides,
	};
}

/** The raw `info` of a `session.*` event for a chat. */
export function rawChat(chat: ChatInfo) {
	return {
		id: chat.id,
		title: chat.title,
		directory: chat.directory,
		...(chat.parentId ? { parentID: chat.parentId } : {}),
		metadata: chat.metadata,
		time: {
			created: chat.createdAt,
			updated: chat.updatedAt,
			...(chat.archivedAt !== undefined ? { archived: chat.archivedAt } : {}),
		},
	};
}
