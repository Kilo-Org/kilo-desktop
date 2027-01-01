import { createKiloClient } from "@kilocode/sdk/v2/client";
import { z } from "zod";

import type {
	InspectedAgent,
	PermissionRequest,
	PermissionRule,
	ServerConnection,
} from "../../../contracts";
import { readChatInfo, type ChatInfo, type KiloEvent } from "./activity";
import { forkHandoffText } from "./fork-handoff";
import { listAllSessionPages } from "./session-list-pages";
import type { PendingRequest } from "./store";

export interface CreateChatParams {
	readonly title?: string;
	readonly agent?: string;
	readonly model?: {
		readonly providerID: string;
		readonly id: string;
		readonly variant?: string | undefined;
	};
	/** This app's stamp; chats without one are never listed (throwaway chats). */
	readonly metadata?: Readonly<Record<string, unknown>>;
	readonly permission?: readonly PermissionRule[];
}

export interface StructuredPromptParams {
	readonly system: string;
	readonly text: string;
	readonly schema: Readonly<Record<string, unknown>>;
	readonly model?: {
		readonly providerID: string;
		readonly modelID: string;
		readonly variant?: string | undefined;
	};
}

export interface ChatPromptParams {
	readonly parts: readonly Readonly<Record<string, unknown>>[];
	readonly agent?: string | undefined;
	readonly model?: { readonly providerID: string; readonly modelID: string } | undefined;
	readonly variant?: string | undefined;
	readonly system?: string | undefined;
}

export interface ChatCommandParams {
	readonly command: string;
	readonly arguments: string;
	readonly agent?: string | undefined;
	readonly model?: { readonly providerID: string; readonly modelID: string } | undefined;
	readonly variant?: string | undefined;
}

export interface SessionDetail {
	readonly id: string;
	readonly title: string;
	readonly directory: string | null;
	readonly parentID: string | null;
	readonly metadata: unknown;
	readonly agent?: string | undefined;
	readonly model?:
		| {
				readonly id: string;
				readonly providerID: string;
				readonly variant?: string | undefined;
		  }
		| undefined;
	readonly time: {
		readonly created: number;
		readonly updated: number;
		readonly compacting?: number | undefined;
		readonly archived?: number | undefined;
	};
}

export interface RawSessionMessageInfo {
	readonly id?: string | undefined;
	readonly role: string;
	readonly time?:
		| {
				readonly created?: number | undefined;
				readonly completed?: number | undefined;
		  }
		| undefined;
	readonly agent?: string | undefined;
	readonly providerID?: string | undefined;
	readonly modelID?: string | undefined;
	readonly variant?: string | undefined;
	readonly cost?: number | undefined;
	readonly tokens?:
		| {
				readonly total?: number | undefined;
				readonly input?: number | undefined;
				readonly output?: number | undefined;
				readonly reasoning?: number | undefined;
				readonly cache?:
					| {
							readonly read?: number | undefined;
							readonly write?: number | undefined;
					  }
					| undefined;
		  }
		| undefined;
	readonly error?:
		| {
				readonly name?: string | undefined;
				readonly message?: string | undefined;
				readonly data?: { readonly message?: unknown } | undefined;
		  }
		| undefined;
}

export interface RawSessionPart {
	readonly type: string;
	readonly time?:
		| {
				readonly start?: number | undefined;
				readonly end?: number | undefined;
				readonly elapsed?: number | undefined;
				readonly created?: number | undefined;
		  }
		| undefined;
	readonly tokens?:
		| {
				readonly total?: number | undefined;
				readonly input?: number | undefined;
				readonly output?: number | undefined;
				readonly reasoning?: number | undefined;
				readonly cache?:
					| {
							readonly read?: number | undefined;
							readonly write?: number | undefined;
					  }
					| undefined;
		  }
		| undefined;
	readonly metrics?:
		| {
				readonly prompt?: number | undefined;
				readonly generation?: number | undefined;
		  }
		| undefined;
	readonly auto?: boolean | undefined;
	readonly overflow?: boolean | undefined;
	readonly synthetic?: boolean | undefined;
	readonly ignored?: boolean | undefined;
	readonly tool?: string | undefined;
	readonly state?:
		| {
				readonly status?: string | undefined;
				readonly time?:
					| {
							readonly start?: number | undefined;
							readonly end?: number | undefined;
							readonly compacted?: number | undefined;
					  }
					| undefined;
		  }
		| undefined;
}

export interface SessionMessageEntry {
	readonly info: RawSessionMessageInfo;
	readonly parts: readonly RawSessionPart[];
}

export interface RawCatalogSkill {
	readonly name?: unknown;
	readonly description?: unknown;
	readonly location?: unknown;
	readonly trusted?: unknown;
	readonly content?: unknown;
}

export interface RawCatalogCommand {
	readonly name?: unknown;
	readonly description?: unknown;
	readonly source?: unknown;
	readonly agent?: unknown;
	readonly model?: unknown;
	readonly subtask?: unknown;
	readonly hints?: unknown;
	readonly template?: unknown;
}

export interface RawCatalogAgent {
	readonly name?: unknown;
	readonly displayName?: unknown;
	readonly description?: unknown;
	readonly mode?: unknown;
	readonly source?: unknown;
	readonly native?: unknown;
	readonly hidden?: unknown;
	readonly deprecated?: unknown;
	readonly model?: unknown;
	readonly prompt?: unknown;
	readonly permission?: unknown;
	readonly options?: unknown;
}

export interface RawCatalogMcpStatus {
	readonly status?: unknown;
	readonly error?: unknown;
}

export interface RawAgentCatalog {
	readonly skills: readonly RawCatalogSkill[];
	readonly commands: readonly RawCatalogCommand[];
	readonly agents: readonly RawCatalogAgent[];
	readonly mcp: Readonly<Record<string, RawCatalogMcpStatus>>;
}

/**
 * Sent with every prompt and command so a slow snapshot waits silently
 * instead of asking "Snapshot is slow — disable snapshots?": every chat shares
 * one server and queues on a per-worktree snapshot lock (the chat pane's policy).
 */
const SNAPSHOT_INITIALIZATION = "wait" as const;

const wakeupCountSchema = z.object({
	sessionID: z.string().min(1),
	pending: z.number().int().nonnegative(),
});
export type WakeupCount = z.output<typeof wakeupCountSchema>;

/**
 * The Kilo server's chats, as kilo.core reads and changes them. Calls that
 * take no directory are global (the list, lookups by id, the event stream) or
 * reach only the server's default directory (statuses, pending prompts);
 * writes go to the chat's own directory, where its project lives.
 */
export interface KiloChatClient {
	/** Every root chat, archived included, from every project. */
	listChats(signal?: AbortSignal): Promise<ChatInfo[]>;
	getChat(id: string, signal?: AbortSignal): Promise<ChatInfo | undefined>;
	statuses(directory?: string, signal?: AbortSignal): Promise<Record<string, { type: string }>>;
	pendingPermissions(directory?: string, signal?: AbortSignal): Promise<PendingRequest[]>;
	pendingQuestions(directory?: string, signal?: AbortSignal): Promise<PendingRequest[]>;
	wakeups(directory: string, signal: AbortSignal): Promise<WakeupCount[]>;
	permissionRequests(directory: string): Promise<PermissionRequest[]>;
	/** The server's global event stream, until `signal` aborts or the server ends it. */
	events(signal: AbortSignal): AsyncIterable<KiloEvent>;
	createChat(directory: string, params: CreateChatParams): Promise<ChatInfo>;
	/**
	 * A new root chat in `directory` with the messages strictly before
	 * `messageId`, the source's metadata and none of its permission rules. The
	 * server announces `session.created` before this resolves.
	 */
	forkChat(directory: string, id: string, messageId: string): Promise<ChatInfo>;
	/**
	 * Hands a fresh fork its hidden note (`forkHandoffText`): a synthetic part
	 * sent without a reply, which the next turn reads and no transcript shows.
	 */
	recordForkHandoff(directory: string, id: string): Promise<void>;
	/** The permission rules stored on the chat; none when it has no rules. */
	getChatPermission(directory: string, id: string): Promise<readonly PermissionRule[]>;
	/** Resolved agent catalog (safe metadata + effective permission rules) for `directory`. */
	listAgents(directory?: string): Promise<InspectedAgent[]>;
	/** Effective merged config returned by Kilo's `GET /config` for `directory`. */
	getConfig(directory?: string): Promise<Record<string, unknown>>;
	/** Detailed session record (`GET /session/:id`), or undefined when the server reports not found. */
	sessionSummary(sessionID: string, directory?: string): Promise<SessionDetail | undefined>;
	/** Session messages and parts (`GET /session/:id/message`), or undefined when not found. */
	sessionMessages(
		sessionID: string,
		directory?: string,
	): Promise<readonly SessionMessageEntry[] | undefined>;
	/** Child sessions (`GET /session/:id/children`), or undefined when not found. */
	sessionChildren(
		sessionID: string,
		directory?: string,
	): Promise<readonly SessionDetail[] | undefined>;
	/** Skills, commands, agents and live MCP server status for `directory`. */
	catalog(directory?: string): Promise<RawAgentCatalog>;
	/**
	 * `archived: null` restores an archived chat; `metadata` replaces the
	 * chat's metadata; `permission` is appended to the chat's rules, never
	 * replacing them.
	 */
	updateChat(
		directory: string,
		id: string,
		patch: {
			readonly title?: string;
			readonly archived?: number | null;
			readonly metadata?: Readonly<Record<string, unknown>>;
			readonly permission?: readonly PermissionRule[];
		},
	): Promise<void>;
	/** A task-focused branch name for the chat's conversation; null while the task isn't clear. */
	generateBranchName(
		directory: string,
		id: string,
		params: { readonly prompt: string; readonly providerID?: string; readonly modelID?: string },
	): Promise<string | null>;
	deleteChat(directory: string, id: string): Promise<void>;
	/** Sends one prompt asking for a JSON answer; resolves the reply's structured output. */
	promptStructured(directory: string, id: string, params: StructuredPromptParams): Promise<unknown>;
	/** Queues a prompt on the chat; resolves once the server has it, not when the turn ends. */
	prompt(directory: string, id: string, params: ChatPromptParams): Promise<void>;
	/** Starts a slash command; resolves once it is sent, leaving it to run. */
	command(directory: string, id: string, params: ChatCommandParams): Promise<void>;
	abortChat(directory: string, id: string): Promise<void>;
	/** Waits for session work and background report delivery; completion is acknowledged on the stream. */
	drainChat(directory: string, id: string, token: string, signal: AbortSignal): Promise<void>;
	replyPermission(
		directory: string,
		requestId: string,
		reply: "once" | "always" | "reject",
		message?: string,
		interactive?: boolean,
	): Promise<void>;
	replyQuestion(directory: string, requestId: string, answers: string[][]): Promise<void>;
	rejectQuestion(directory: string, requestId: string): Promise<void>;
}

const at = (directory: string | undefined) => (directory ? { directory } : {});

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

const asNonEmptyString = (value: unknown): string | undefined =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const asFiniteNumber = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

function isNotFoundError(error: unknown): boolean {
	const check = (value: unknown): boolean => {
		const record = asRecord(value);
		if (!record) return false;
		if (record.name === "NotFoundError" || record._tag === "NotFoundError") return true;
		if (record.status === 404 || record.statusCode === 404) return true;
		if (record.body !== undefined && check(record.body)) return true;
		return false;
	};
	if (check(error)) return true;
	if (error instanceof Error && error.cause !== undefined && check(error.cause)) return true;
	return false;
}

export function readSessionMessages(value: unknown): readonly SessionMessageEntry[] {
	if (!Array.isArray(value)) return [];
	const out: SessionMessageEntry[] = [];
	for (const item of value) {
		const record = asRecord(item);
		const info = asRecord(record?.info);
		if (!record || !info || typeof info.role !== "string") continue;
		const parts = Array.isArray(record.parts)
			? record.parts.filter(
					(part): part is RawSessionPart =>
						typeof part === "object" &&
						part !== null &&
						typeof (part as Record<string, unknown>).type === "string",
				)
			: [];
		out.push({
			info: info as unknown as RawSessionMessageInfo,
			parts,
		});
	}
	return out;
}

export function readSessionDetail(value: unknown): SessionDetail | undefined {
	const raw = asRecord(value);
	const id = asNonEmptyString(raw?.id);
	const time = asRecord(raw?.time);
	const created = asFiniteNumber(time?.created);
	if (!raw || !id || created === undefined) return undefined;
	const updated = asFiniteNumber(time?.updated) ?? created;
	const compacting = asFiniteNumber(time?.compacting);
	const archived = asFiniteNumber(time?.archived);
	const agent = asNonEmptyString(raw.agent);
	const rawModel = asRecord(raw.model);
	const modelId = asNonEmptyString(rawModel?.id);
	const modelProviderID = asNonEmptyString(rawModel?.providerID);
	const modelVariant = asNonEmptyString(rawModel?.variant);
	const model =
		modelId && modelProviderID
			? {
					id: modelId,
					providerID: modelProviderID,
					...(modelVariant !== undefined ? { variant: modelVariant } : {}),
				}
			: undefined;
	return {
		id,
		title: typeof raw.title === "string" ? raw.title : "",
		directory: asNonEmptyString(raw.directory) ?? null,
		parentID: asNonEmptyString(raw.parentID) ?? null,
		metadata: raw.metadata ?? null,
		...(agent !== undefined ? { agent } : {}),
		...(model !== undefined ? { model } : {}),
		time: {
			created,
			updated,
			...(compacting !== undefined ? { compacting } : {}),
			...(archived !== undefined ? { archived } : {}),
		},
	};
}

/**
 * A fork replays its whole copied transcript twice on `/global/event`: as the
 * usual events and as durable `sync` copies, which nothing here reads. VS Code
 * and JetBrains send the same header.
 */
const SKIP_FORK_SYNC_HEADERS = { "x-kilo-sse-skip-fork-sync": "1" } as const;

/** A `KiloChatClient` over the Kilo SDK. The client carries no directory: with one, listing is scoped to that project. */
export function createKiloChatClient(
	connection: ServerConnection,
	wakeupFetch?: typeof fetch,
): KiloChatClient {
	const client = createKiloClient({
		baseUrl: connection.baseUrl,
		headers: {
			Authorization: `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`,
		},
	});
	const options = { throwOnError: true } as const;
	const readOptions = (signal?: AbortSignal) => (signal ? { ...options, signal } : options);
	const toInfo = (value: unknown) => {
		const info = readChatInfo(value);
		if (!info) throw new Error("The Kilo server returned an unreadable chat.");
		return info;
	};
	return {
		async listChats(signal) {
			const rows = await listAllSessionPages(async (query) => {
				const { data } = await client.experimental.session.list(query, readOptions(signal));
				return (data ?? []) as unknown as { id: string; time: { updated: number } }[];
			});
			return rows.flatMap((row) => readChatInfo(row) ?? []);
		},
		async getChat(sessionID, signal) {
			const { data, response, error } = await client.session.get(
				{ sessionID },
				{ ...(signal ? { signal } : {}) },
			);
			if (response?.status === 404) return undefined;
			if (error !== undefined) throw error;
			return toInfo(data);
		},
		async statuses(directory, signal) {
			const { data } = await client.session.status(at(directory), readOptions(signal));
			return (data ?? {}) as Record<string, { type: string }>;
		},
		async pendingPermissions(directory, signal) {
			const { data } = await client.permission.list(at(directory), readOptions(signal));
			return (data ?? []).map(({ id, sessionID }) => ({ id, sessionID }));
		},
		async permissionRequests(directory) {
			const { data } = await client.permission.list(at(directory), options);
			return (data ?? []).map(({ id, sessionID, permission, patterns, metadata }) => ({
				id,
				chatId: sessionID,
				permission,
				patterns: [...(patterns ?? [])],
				metadata: { ...metadata },
			}));
		},
		async pendingQuestions(directory, signal) {
			const { data } = await client.question.list(at(directory), readOptions(signal));
			return (data ?? []).map(({ id, sessionID }) => ({ id, sessionID }));
		},
		async wakeups(directory, signal) {
			const { data } = await client.kilocode.wakeups(
				{ directory },
				{ ...options, signal, ...(wakeupFetch ? { fetch: wakeupFetch } : {}) },
			);
			return z.array(wakeupCountSchema).parse(data);
		},
		async *events(signal) {
			// The provider owns reconnect hydration and drain-token rotation.
			const subscription = await client.global.event({
				signal,
				sseMaxRetryAttempts: 1,
				headers: SKIP_FORK_SYNC_HEADERS,
			});
			const stream = subscription.stream as AsyncIterable<{
				directory?: string;
				payload?: { type?: unknown; properties?: Record<string, unknown> };
			}>;
			for await (const event of stream) {
				if (signal.aborted) return;
				const type = event.payload?.type;
				if (typeof type !== "string") continue;
				yield { type, properties: event.payload?.properties ?? {}, directory: event.directory };
			}
		},
		async createChat(directory, params) {
			const { data } = await client.session.create(
				{
					directory,
					...(params.title ? { title: params.title } : {}),
					...(params.agent ? { agent: params.agent } : {}),
					...(params.model
						? {
								model: {
									providerID: params.model.providerID,
									id: params.model.id,
									...(params.model.variant ? { variant: params.model.variant } : {}),
								},
							}
						: {}),
					...(params.metadata ? { metadata: { ...params.metadata } } : {}),
					...(params.permission ? { permission: [...params.permission] } : {}),
				},
				options,
			);
			return toInfo(data);
		},
		async updateChat(directory, sessionID, patch) {
			await client.session.update(
				{
					sessionID,
					directory,
					...(patch.title !== undefined ? { title: patch.title } : {}),
					// Kilo clears the archive time with null, which its SDK types don't say.
					...(patch.archived !== undefined ? { time: { archived: patch.archived as number } } : {}),
					...(patch.metadata !== undefined ? { metadata: { ...patch.metadata } } : {}),
					...(patch.permission !== undefined ? { permission: [...patch.permission] } : {}),
				},
				options,
			);
		},
		async forkChat(directory, sessionID, messageID) {
			const { data } = await client.session.fork({ sessionID, directory, messageID }, options);
			return toInfo(data);
		},
		async recordForkHandoff(directory, sessionID) {
			await client.session.promptAsync(
				{
					sessionID,
					directory,
					noReply: true,
					parts: [{ type: "text", text: forkHandoffText(directory), synthetic: true }],
				},
				options,
			);
		},
		async getChatPermission(directory, sessionID) {
			const { data } = await client.session.get({ sessionID, directory }, options);
			return data?.permission ?? [];
		},
		async listAgents(directory) {
			const { data } = await client.app.agents(at(directory), options);
			return (data ?? []).flatMap((agent) => {
				if (!agent || typeof agent.name !== "string") return [];
				const mode =
					agent.mode === "primary" || agent.mode === "subagent" || agent.mode === "all"
						? agent.mode
						: "primary";
				const permission: PermissionRule[] = [];
				if (Array.isArray(agent.permission)) {
					for (const rule of agent.permission) {
						if (
							rule &&
							typeof rule.permission === "string" &&
							typeof rule.pattern === "string" &&
							(rule.action === "allow" || rule.action === "ask" || rule.action === "deny")
						) {
							permission.push({
								permission: rule.permission,
								pattern: rule.pattern,
								action: rule.action,
							});
						}
					}
				}
				return [
					{
						name: agent.name,
						...(typeof agent.displayName === "string" ? { displayName: agent.displayName } : {}),
						mode,
						...(typeof agent.native === "boolean" ? { native: agent.native } : {}),
						...(typeof agent.hidden === "boolean" ? { hidden: agent.hidden } : {}),
						permission,
					},
				];
			});
		},
		async getConfig(directory) {
			const { data } = await client.config.get(at(directory), options);
			return data && typeof data === "object" && !Array.isArray(data)
				? (data as Record<string, unknown>)
				: {};
		},
		async sessionSummary(sessionID, directory) {
			try {
				const { data } = await client.session.get({ sessionID, ...at(directory) }, options);
				return readSessionDetail(data);
			} catch (error) {
				if (isNotFoundError(error)) return undefined;
				throw error;
			}
		},
		async sessionMessages(sessionID, directory) {
			try {
				const { data } = await client.session.messages({ sessionID, ...at(directory) }, options);
				return readSessionMessages(data);
			} catch (error) {
				if (isNotFoundError(error)) return undefined;
				throw error;
			}
		},
		async sessionChildren(sessionID, directory) {
			try {
				const { data } = await client.session.children({ sessionID, ...at(directory) }, options);
				return Array.isArray(data) ? data.flatMap((item) => readSessionDetail(item) ?? []) : [];
			} catch (error) {
				if (isNotFoundError(error)) return undefined;
				throw error;
			}
		},
		async catalog(directory) {
			const query = at(directory);
			const [skillsRes, commandsRes, agentsRes, mcpRes] = await Promise.all([
				client.app.skills(query, options),
				client.command.list(query, options),
				client.app.agents(query, options),
				client.mcp.status(query, options),
			]);
			return {
				skills: Array.isArray(skillsRes.data) ? (skillsRes.data as readonly RawCatalogSkill[]) : [],
				commands: Array.isArray(commandsRes.data)
					? (commandsRes.data as readonly RawCatalogCommand[])
					: [],
				agents: Array.isArray(agentsRes.data) ? (agentsRes.data as readonly RawCatalogAgent[]) : [],
				mcp:
					mcpRes.data && typeof mcpRes.data === "object" && !Array.isArray(mcpRes.data)
						? (mcpRes.data as Readonly<Record<string, RawCatalogMcpStatus>>)
						: {},
			};
		},
		async generateBranchName(directory, sessionID, params) {
			const { data } = await client.branchName.generate(
				{
					sessionID,
					directory,
					prompt: params.prompt,
					...(params.providerID ? { providerID: params.providerID } : {}),
					...(params.modelID ? { modelID: params.modelID } : {}),
				},
				options,
			);
			return data?.branch ?? null;
		},
		async deleteChat(directory, sessionID) {
			await client.session.delete({ sessionID, directory }, options);
		},
		async promptStructured(directory, sessionID, params) {
			const { data } = await client.session.prompt(
				{
					sessionID,
					directory,
					...(params.model
						? { model: { providerID: params.model.providerID, modelID: params.model.modelID } }
						: {}),
					...(params.model?.variant ? { variant: params.model.variant } : {}),
					// A hidden chat: a snapshot question here would block unseen.
					snapshotInitialization: "wait",
					format: { type: "json_schema", schema: { ...params.schema } },
					system: params.system,
					parts: [{ type: "text", text: params.text }],
				},
				options,
			);
			return (data?.info as { structured?: unknown } | undefined)?.structured;
		},
		async prompt(directory, sessionID, params) {
			await client.session.promptAsync(
				{
					sessionID,
					directory,
					parts: params.parts.map((part) => ({ ...part })) as never,
					...(params.agent ? { agent: params.agent } : {}),
					...(params.model ? { model: { ...params.model } } : {}),
					...(params.variant ? { variant: params.variant } : {}),
					...(params.system ? { system: params.system } : {}),
					snapshotInitialization: SNAPSHOT_INITIALIZATION,
				},
				options,
			);
		},
		async command(directory, sessionID, params) {
			// The command call answers only once the command has run; the turn is
			// followed on the event stream like any other.
			void client.session
				.command(
					{
						sessionID,
						directory,
						command: params.command,
						arguments: params.arguments,
						...(params.agent ? { agent: params.agent } : {}),
						...(params.model
							? { model: `${params.model.providerID}/${params.model.modelID}` }
							: {}),
						...(params.variant ? { variant: params.variant } : {}),
						snapshotInitialization: SNAPSHOT_INITIALIZATION,
					},
					options,
				)
				.catch(() => undefined);
		},
		async abortChat(directory, sessionID) {
			await client.session.abort({ sessionID, directory }, options);
		},
		async drainChat(directory, sessionID, token, signal) {
			await client.kilocode.drainSession({ sessionID, directory, token }, { ...options, signal });
		},
		async replyPermission(directory, requestID, reply, message, interactive) {
			await client.permission.reply(
				{
					requestID,
					directory,
					reply,
					...(message !== undefined ? { message } : {}),
					...(interactive && reply !== "reject" ? { interactive: true } : {}),
				},
				options,
			);
		},
		async replyQuestion(directory, requestID, answers) {
			await client.question.reply({ requestID, directory, answers }, options);
		},
		async rejectQuestion(directory, requestID) {
			await client.question.reject({ requestID, directory }, options);
		},
	};
}
