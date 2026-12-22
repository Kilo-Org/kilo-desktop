import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";

import {
	Chats,
	KiloServer,
	Models,
	SessionInfo,
	readWorkSessionIdFromMetadata,
	type ChatStats,
	type ChatStatsModel,
	type ChatSummary,
	type CompactionStats,
	type ContextStats,
	type ErrorStats,
	type LastError,
	type LastStepSpeed,
	type ModelUsageStats,
	type SpeedStats,
	type StatsTotals,
	type TokenCounts,
	type ToolCallByName,
	type ToolCallStats,
	type UsageStats,
	type WorkSessionStats,
} from "../../contracts";
import type {
	ConversationsService,
	KiloChatClient,
	KiloEvent,
	RawSessionMessageInfo,
	SessionDetail,
	SessionMessageEntry,
} from "./conversations";

/**
 * Provides the read-only `kilo.core/session-info` domain object.
 *
 * Ownership & invariants:
 * - Reads exclusively through `ConversationsService`'s existing shared client
 *   and single global event stream; never opens a new connection, exposes
 *   credentials, or returns prompt/transcript text.
 * - Memoizes derived single-session `ChatStats` (never raw message payloads)
 *   per `chatId` with an idle TTL safety net (`<= 10 s`) and coalesces
 *   concurrent fetches for the same chat.
 * - Invalidates per-chat entries on session/message/part/compaction server
 *   events (bumping a per-chat generation counter so an in-flight read cannot
 *   write stale data into the cache) and emits `updated` throttled to `<= 2/s`
 *   per `chatId` (leading + trailing 500 ms window).
 * - Never folds subagent metrics into a parent `ChatStats`; subagents appear
 *   only under `children` when `includeSubagents: true` (depth <= 4, <= 100
 *   sessions total per call).
 */

const DEFAULT_IDLE_TTL_MS = 10_000;
const DEFAULT_THROTTLE_MS = 500;
const MAX_SUBAGENT_DEPTH = 4;
const MAX_SESSIONS_TOTAL = 100;
const MAX_ERROR_MESSAGE_LENGTH = 500;

const SESSION_INFO_EVENT_TYPES = new Set([
	"session.created",
	"session.updated",
	"session.deleted",
	"session.status",
	"session.idle",
	"session.error",
	"session.compacted",
	"message.updated",
	"message.removed",
	"message.part.updated",
	"message.part.removed",
]);

export interface ModelContextLookup {
	readonly contextWindow?: number | undefined;
}

export interface DeriveChatStatsInput {
	readonly chatId: string;
	readonly session: SessionDetail | undefined;
	readonly summary: ChatSummary | undefined;
	readonly messages: readonly SessionMessageEntry[];
	readonly models: Readonly<Record<string, ModelContextLookup>>;
	readonly computedAt: number;
}

export interface SessionInfoOptions {
	readonly now?: () => number;
	readonly idleTtlMs?: number;
	readonly throttleMs?: number;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

const asNonEmptyString = (value: unknown): string | undefined =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const finiteNumber = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const nonNegative = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function capErrorMessage(message: string): string {
	return message.length > MAX_ERROR_MESSAGE_LENGTH
		? `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…`
		: message;
}

function makeTokenCounts(
	input: number,
	output: number,
	reasoning: number,
	cacheRead: number,
	cacheWrite: number,
): TokenCounts {
	return {
		input,
		output,
		reasoning,
		cacheRead,
		cacheWrite,
		total: input + output + reasoning + cacheRead + cacheWrite,
	};
}

function messageTimestamp(info: RawSessionMessageInfo): number | undefined {
	return finiteNumber(info.time?.completed) ?? finiteNumber(info.time?.created);
}

function sortModels(models: ModelUsageStats[]): ModelUsageStats[] {
	return models.sort(
		(a, b) =>
			b.cost - a.cost ||
			b.tokens.total - a.tokens.total ||
			compareStrings(a.providerID, b.providerID) ||
			compareStrings(a.modelID, b.modelID),
	);
}

function sortTools(tools: ToolCallByName[]): ToolCallByName[] {
	return tools.sort((a, b) => b.count - a.count || compareStrings(a.name, b.name));
}

function readAssistantErrorMessage(error: NonNullable<RawSessionMessageInfo["error"]>): string {
	const dataMsg = asNonEmptyString(error.data?.message);
	const directMsg = asNonEmptyString(error.message);
	const name = asNonEmptyString(error.name);
	return capErrorMessage(dataMsg ?? directMsg ?? name ?? "Unknown error");
}

function isHiddenUserMessage(parts: readonly SessionMessageEntry["parts"][number][]): boolean {
	if (parts.length === 0) return false;
	return parts.every(
		(part) => part.type === "compaction" || part.synthetic === true || part.ignored === true,
	);
}

/** Derives one session's own `ChatStats` from its session metadata, summary, and messages. */
export function deriveChatStats(input: DeriveChatStatsInput): ChatStats {
	const { chatId, session, summary, messages, models, computedAt } = input;

	let turns = 0;
	let requests = 0;
	let cost = 0;
	let totalInput = 0;
	let totalOutput = 0;
	let totalReasoning = 0;
	let totalCacheRead = 0;
	let totalCacheWrite = 0;

	const modelBuckets = new Map<
		string,
		{
			providerID: string;
			modelID: string;
			requests: number;
			cost: number;
			input: number;
			output: number;
			reasoning: number;
			cacheRead: number;
			cacheWrite: number;
		}
	>();

	let newestTokensMsg:
		| { total: number; providerID: string; modelID: string; at: number }
		| undefined;
	let newestAgent: { value: string; at: number } | undefined;
	let newestModel: { value: ChatStatsModel; at: number } | undefined;

	let totalGenerated = 0;
	let totalElapsedMs = 0;
	let lastStep: LastStepSpeed | null = null;

	let compactionsTotal = 0;
	let compactionsAuto = 0;
	let compactionsManual = 0;
	let compactionsOverflow = 0;
	let compactionsLastAt: number | null = null;

	let toolTotal = 0;
	let toolRunning = 0;
	let toolErrors = 0;
	const toolBuckets = new Map<string, { count: number; errors: number }>();

	let failedRequests = 0;
	let lastError: LastError | null = null;

	let earliestCreated: number | null = null;
	let latestActivity: number | null = null;

	const recordActivity = (t: number | undefined) => {
		if (t === undefined) return;
		latestActivity = latestActivity === null ? t : Math.max(latestActivity, t);
	};

	for (const entry of messages) {
		if (!entry || typeof entry !== "object" || !entry.info || typeof entry.info !== "object") {
			continue;
		}
		const { info } = entry;
		const parts = Array.isArray(entry.parts) ? entry.parts : [];
		const created = finiteNumber(info.time?.created);
		const completed = finiteNumber(info.time?.completed);
		const msgAt = messageTimestamp(info);

		if (created !== undefined) {
			earliestCreated = earliestCreated === null ? created : Math.min(earliestCreated, created);
			recordActivity(created);
		}
		recordActivity(completed);

		if (info.role === "user") {
			if (!isHiddenUserMessage(parts)) {
				turns += 1;
			}
		} else if (info.role === "assistant") {
			requests += 1;
			const msgCost = nonNegative(info.cost);
			cost += msgCost;

			const tIn = nonNegative(info.tokens?.input);
			const tOut = nonNegative(info.tokens?.output);
			const tReason = nonNegative(info.tokens?.reasoning);
			const tCacheRead = nonNegative(info.tokens?.cache?.read);
			const tCacheWrite = nonNegative(info.tokens?.cache?.write);
			const tTotal = tIn + tOut + tReason + tCacheRead + tCacheWrite;

			totalInput += tIn;
			totalOutput += tOut;
			totalReasoning += tReason;
			totalCacheRead += tCacheRead;
			totalCacheWrite += tCacheWrite;

			const providerID = typeof info.providerID === "string" ? info.providerID : "";
			const modelID = typeof info.modelID === "string" ? info.modelID : "";
			if (providerID.length > 0 || modelID.length > 0) {
				const key = `${providerID}\0${modelID}`;
				const existing = modelBuckets.get(key);
				if (existing) {
					existing.requests += 1;
					existing.cost += msgCost;
					existing.input += tIn;
					existing.output += tOut;
					existing.reasoning += tReason;
					existing.cacheRead += tCacheRead;
					existing.cacheWrite += tCacheWrite;
				} else {
					modelBuckets.set(key, {
						providerID,
						modelID,
						requests: 1,
						cost: msgCost,
						input: tIn,
						output: tOut,
						reasoning: tReason,
						cacheRead: tCacheRead,
						cacheWrite: tCacheWrite,
					});
				}
			}

			const rankAt = msgAt ?? Number.NEGATIVE_INFINITY;
			if (tTotal > 0 && (!newestTokensMsg || rankAt >= newestTokensMsg.at)) {
				newestTokensMsg = { total: tTotal, providerID, modelID, at: rankAt };
			}

			const agentName = asNonEmptyString(info.agent);
			if (agentName !== undefined && (!newestAgent || rankAt >= newestAgent.at)) {
				newestAgent = { value: agentName, at: rankAt };
			}

			if (
				providerID.length > 0 &&
				modelID.length > 0 &&
				(!newestModel || rankAt >= newestModel.at)
			) {
				const variant = asNonEmptyString(info.variant);
				newestModel = {
					value: {
						providerID,
						modelID,
						...(variant !== undefined ? { variant } : {}),
					},
					at: rankAt,
				};
			}

			if (info.error && typeof info.error === "object") {
				const errName = asNonEmptyString(info.error.name);
				if (errName !== "MessageAbortedError") {
					failedRequests += 1;
					const errAt = msgAt ?? 0;
					if (!lastError || errAt >= lastError.at) {
						lastError = { message: readAssistantErrorMessage(info.error), at: errAt };
					}
				}
			}
		}

		for (const part of parts) {
			recordActivity(finiteNumber(part.time?.start));
			recordActivity(finiteNumber(part.time?.end));
			recordActivity(finiteNumber(part.time?.created));
			recordActivity(finiteNumber(part.state?.time?.start));
			recordActivity(finiteNumber(part.state?.time?.end));
			recordActivity(finiteNumber(part.state?.time?.compacted));

			if (part.type === "step-finish") {
				let elapsed = finiteNumber(part.time?.elapsed);
				if (elapsed === undefined) {
					const start = finiteNumber(part.time?.start);
					const end = finiteNumber(part.time?.end);
					if (start !== undefined && end !== undefined) {
						elapsed = end - start;
					}
				}
				if (elapsed !== undefined && elapsed > 0) {
					const generatedTokens =
						nonNegative(part.tokens?.output) + nonNegative(part.tokens?.reasoning);
					const serverGeneration = finiteNumber(part.metrics?.generation);
					const tokensPerSecond =
						serverGeneration !== undefined && serverGeneration >= 0
							? serverGeneration
							: generatedTokens / (elapsed / 1000);
					const stepAt =
						msgAt ?? finiteNumber(part.time?.end) ?? finiteNumber(part.time?.start) ?? 0;

					totalGenerated += generatedTokens;
					totalElapsedMs += elapsed;
					if (!lastStep || stepAt >= lastStep.at) {
						lastStep = {
							tokensPerSecond,
							generatedTokens,
							elapsedMs: elapsed,
							at: stepAt,
						};
					}
				}
			} else if (part.type === "compaction") {
				compactionsTotal += 1;
				if (part.auto === true) compactionsAuto += 1;
				else if (part.auto === false) compactionsManual += 1;
				if (part.overflow === true) compactionsOverflow += 1;
				if (msgAt !== undefined) {
					compactionsLastAt =
						compactionsLastAt === null ? msgAt : Math.max(compactionsLastAt, msgAt);
				}
			} else if (part.type === "tool") {
				toolTotal += 1;
				const status = part.state?.status;
				const isError = status === "error";
				if (status === "pending" || status === "running") toolRunning += 1;
				if (isError) toolErrors += 1;
				const name = asNonEmptyString(part.tool) ?? "unknown";
				const existing = toolBuckets.get(name);
				if (existing) {
					existing.count += 1;
					if (isError) existing.errors += 1;
				} else {
					toolBuckets.set(name, { count: 1, errors: isError ? 1 : 0 });
				}
			}
		}
	}

	const usage: UsageStats = {
		cost,
		tokens: makeTokenCounts(
			totalInput,
			totalOutput,
			totalReasoning,
			totalCacheRead,
			totalCacheWrite,
		),
		turns,
		requests,
		models: sortModels(
			[...modelBuckets.values()].map((bucket) => ({
				providerID: bucket.providerID,
				modelID: bucket.modelID,
				requests: bucket.requests,
				cost: bucket.cost,
				tokens: makeTokenCounts(
					bucket.input,
					bucket.output,
					bucket.reasoning,
					bucket.cacheRead,
					bucket.cacheWrite,
				),
			})),
		),
	};

	const context: ContextStats = (() => {
		if (!newestTokensMsg) {
			return { used: 0, window: null, percent: null };
		}
		const used = newestTokensMsg.total;
		const key = `${newestTokensMsg.providerID}/${newestTokensMsg.modelID}`;
		const rawWindow = models[key]?.contextWindow;
		const window =
			typeof rawWindow === "number" && Number.isFinite(rawWindow) && rawWindow >= 0
				? rawWindow
				: null;
		const percent = window !== null && window > 0 ? (used / window) * 100 : null;
		return { used, window, percent };
	})();

	const speed: SpeedStats = {
		lastStep,
		average:
			totalElapsedMs > 0
				? {
						tokensPerSecond: totalGenerated / (totalElapsedMs / 1000),
						generatedTokens: totalGenerated,
						elapsedMs: totalElapsedMs,
					}
				: null,
	};

	const compactions: CompactionStats = {
		total: compactionsTotal,
		auto: compactionsAuto,
		manual: compactionsManual,
		overflow: compactionsOverflow,
		active: session?.time.compacting != null,
		lastAt: compactionsLastAt,
	};

	const toolCalls: ToolCallStats = {
		total: toolTotal,
		running: toolRunning,
		errors: toolErrors,
		byTool: sortTools(
			[...toolBuckets.entries()].map(([name, counts]) => ({
				name,
				count: counts.count,
				errors: counts.errors,
			})),
		),
	};

	const errors: ErrorStats = {
		failedRequests,
		last: lastError,
	};

	const sessionModel: ChatStatsModel | null = session?.model
		? {
				providerID: session.model.providerID,
				modelID: session.model.id,
				...(session.model.variant !== undefined ? { variant: session.model.variant } : {}),
			}
		: null;

	return {
		chatId,
		title: summary ? summary.title : (session?.title ?? null),
		directory: summary ? summary.directory : (session?.directory ?? null),
		workSessionId: summary
			? summary.workSessionId
			: (readWorkSessionIdFromMetadata(session?.metadata) ?? null),
		parentId: summary ? summary.parentId : (session?.parentID ?? null),
		status: summary ? summary.activity.status : "unknown",
		agent: newestAgent?.value ?? session?.agent ?? null,
		model: newestModel?.value ?? sessionModel,
		startedAt: earliestCreated ?? session?.time.created ?? null,
		lastActivityAt: latestActivity ?? session?.time.updated ?? null,
		usage,
		context,
		speed,
		compactions,
		toolCalls,
		errors,
		computedAt,
	};
}

function flattenChatStats(chats: readonly ChatStats[], out: ChatStats[] = []): ChatStats[] {
	for (const chat of chats) {
		out.push(chat);
		if (chat.children && chat.children.length > 0) {
			flattenChatStats(chat.children, out);
		}
	}
	return out;
}

/** Pure rollup of `ChatStats[]` (including any recursive `children`). */
export function aggregateStats(chats: readonly ChatStats[]): StatsTotals {
	const all = flattenChatStats(chats);

	let cost = 0;
	let turns = 0;
	let requests = 0;
	let totalInput = 0;
	let totalOutput = 0;
	let totalReasoning = 0;
	let totalCacheRead = 0;
	let totalCacheWrite = 0;

	const modelBuckets = new Map<
		string,
		{
			providerID: string;
			modelID: string;
			requests: number;
			cost: number;
			input: number;
			output: number;
			reasoning: number;
			cacheRead: number;
			cacheWrite: number;
		}
	>();

	let totalGenerated = 0;
	let totalElapsedMs = 0;
	let lastStep: LastStepSpeed | null = null;

	let compactionsTotal = 0;
	let compactionsAuto = 0;
	let compactionsManual = 0;
	let compactionsOverflow = 0;
	let compactionsActive = false;
	let compactionsLastAt: number | null = null;

	let toolTotal = 0;
	let toolRunning = 0;
	let toolErrors = 0;
	const toolBuckets = new Map<string, { count: number; errors: number }>();

	let failedRequests = 0;
	let lastError: LastError | null = null;

	for (const chat of all) {
		cost += chat.usage.cost;
		turns += chat.usage.turns;
		requests += chat.usage.requests;
		totalInput += chat.usage.tokens.input;
		totalOutput += chat.usage.tokens.output;
		totalReasoning += chat.usage.tokens.reasoning;
		totalCacheRead += chat.usage.tokens.cacheRead;
		totalCacheWrite += chat.usage.tokens.cacheWrite;

		for (const m of chat.usage.models) {
			const key = `${m.providerID}\0${m.modelID}`;
			const existing = modelBuckets.get(key);
			if (existing) {
				existing.requests += m.requests;
				existing.cost += m.cost;
				existing.input += m.tokens.input;
				existing.output += m.tokens.output;
				existing.reasoning += m.tokens.reasoning;
				existing.cacheRead += m.tokens.cacheRead;
				existing.cacheWrite += m.tokens.cacheWrite;
			} else {
				modelBuckets.set(key, {
					providerID: m.providerID,
					modelID: m.modelID,
					requests: m.requests,
					cost: m.cost,
					input: m.tokens.input,
					output: m.tokens.output,
					reasoning: m.tokens.reasoning,
					cacheRead: m.tokens.cacheRead,
					cacheWrite: m.tokens.cacheWrite,
				});
			}
		}

		if (chat.speed.average) {
			totalGenerated += chat.speed.average.generatedTokens;
			totalElapsedMs += chat.speed.average.elapsedMs;
		}
		if (chat.speed.lastStep && (!lastStep || chat.speed.lastStep.at >= lastStep.at)) {
			lastStep = chat.speed.lastStep;
		}

		compactionsTotal += chat.compactions.total;
		compactionsAuto += chat.compactions.auto;
		compactionsManual += chat.compactions.manual;
		compactionsOverflow += chat.compactions.overflow;
		if (chat.compactions.active) compactionsActive = true;
		if (chat.compactions.lastAt !== null) {
			compactionsLastAt =
				compactionsLastAt === null
					? chat.compactions.lastAt
					: Math.max(compactionsLastAt, chat.compactions.lastAt);
		}

		toolTotal += chat.toolCalls.total;
		toolRunning += chat.toolCalls.running;
		toolErrors += chat.toolCalls.errors;
		for (const tool of chat.toolCalls.byTool) {
			const existing = toolBuckets.get(tool.name);
			if (existing) {
				existing.count += tool.count;
				existing.errors += tool.errors;
			} else {
				toolBuckets.set(tool.name, { count: tool.count, errors: tool.errors });
			}
		}

		failedRequests += chat.errors.failedRequests;
		if (chat.errors.last && (!lastError || chat.errors.last.at >= lastError.at)) {
			lastError = chat.errors.last;
		}
	}

	return {
		usage: {
			cost,
			tokens: makeTokenCounts(
				totalInput,
				totalOutput,
				totalReasoning,
				totalCacheRead,
				totalCacheWrite,
			),
			turns,
			requests,
			models: sortModels(
				[...modelBuckets.values()].map((bucket) => ({
					providerID: bucket.providerID,
					modelID: bucket.modelID,
					requests: bucket.requests,
					cost: bucket.cost,
					tokens: makeTokenCounts(
						bucket.input,
						bucket.output,
						bucket.reasoning,
						bucket.cacheRead,
						bucket.cacheWrite,
					),
				})),
			),
		},
		speed: {
			lastStep,
			average:
				totalElapsedMs > 0
					? {
							tokensPerSecond: totalGenerated / (totalElapsedMs / 1000),
							generatedTokens: totalGenerated,
							elapsedMs: totalElapsedMs,
						}
					: null,
		},
		compactions: {
			total: compactionsTotal,
			auto: compactionsAuto,
			manual: compactionsManual,
			overflow: compactionsOverflow,
			active: compactionsActive,
			lastAt: compactionsLastAt,
		},
		toolCalls: {
			total: toolTotal,
			running: toolRunning,
			errors: toolErrors,
			byTool: sortTools(
				[...toolBuckets.entries()].map(([name, counts]) => ({
					name,
					count: counts.count,
					errors: counts.errors,
				})),
			),
		},
		errors: {
			failedRequests,
			last: lastError,
		},
	};
}

/** Extracts affected chat IDs from a raw server event, if stats for those chats may have changed. */
export function affectedChatIdsFromEvent(event: KiloEvent): readonly string[] {
	if (!SESSION_INFO_EVENT_TYPES.has(event.type)) return [];
	const props = event.properties;
	const info = asRecord(props.info);
	const part = asRecord(props.part);
	const ids = new Set<string>();

	const primary =
		asNonEmptyString(props.sessionID) ??
		asNonEmptyString(info?.sessionID) ??
		asNonEmptyString(part?.sessionID) ??
		(event.type === "session.created" ||
		event.type === "session.updated" ||
		event.type === "session.deleted"
			? asNonEmptyString(info?.id)
			: undefined);
	if (primary) ids.add(primary);

	if (
		event.type === "session.created" ||
		event.type === "session.updated" ||
		event.type === "session.deleted"
	) {
		const parentID = asNonEmptyString(info?.parentID);
		if (parentID) ids.add(parentID);
	}

	return [...ids];
}

interface CacheEntry {
	readonly stats: ChatStats;
	readonly expiresAt: number;
}

interface InflightEntry {
	readonly promise: Promise<ChatStats | undefined>;
	readonly generation: number;
}

interface ThrottleState {
	lastEmittedAt: number;
	timer: ReturnType<typeof setTimeout> | undefined;
}

interface TraversalBudget {
	remaining: number;
}

export function provideSessionInfo(
	sdk: PluginSdk,
	conversations: ConversationsService,
	options: SessionInfoOptions = {},
): void {
	const now = options.now ?? (() => Date.now());
	const idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
	const throttleMs = options.throttleMs ?? DEFAULT_THROTTLE_MS;

	sdk.domainObjects.provide(SessionInfo, (ctx) => {
		const cache = new Map<string, CacheEntry>();
		const inflight = new Map<string, InflightEntry>();
		const generations = new Map<string, number>();
		let globalGeneration = 0;

		const throttles = new Map<string, ThrottleState>();
		let disposed = false;

		const generationOf = (chatId: string) => globalGeneration + (generations.get(chatId) ?? 0);

		function pruneExpired(currentTime: number): void {
			for (const [id, entry] of cache) {
				if (currentTime >= entry.expiresAt) {
					cache.delete(id);
				}
			}
			for (const [id, state] of throttles) {
				if (state.timer === undefined && currentTime - state.lastEmittedAt >= throttleMs) {
					throttles.delete(id);
				}
			}
			for (const id of generations.keys()) {
				if (!cache.has(id) && !inflight.has(id)) {
					generations.delete(id);
				}
			}
		}

		function invalidateAll(): void {
			globalGeneration += 1;
			cache.clear();
			inflight.clear();
			generations.clear();
		}

		function ensureServerReady(): void {
			const server = ctx.domainObjects.get(KiloServer);
			if (!server || server.getState().status !== "ready") {
				throw new KernelError("UNAVAILABLE", "The Kilo server is not ready.");
			}
		}

		async function connectClient(): Promise<KiloChatClient> {
			ensureServerReady();
			try {
				const { client } = await conversations.connected();
				return client;
			} catch (error) {
				if (error instanceof KernelError) throw error;
				throw new KernelError(
					"UNAVAILABLE",
					`The Kilo server is not available: ${errorText(error)}`,
				);
			}
		}

		function readModels(): Readonly<Record<string, ModelContextLookup>> {
			return ctx.domainObjects.get(Models)?.getState().models ?? {};
		}

		async function serverCall<T>(label: string, run: () => Promise<T>): Promise<T> {
			try {
				return await run();
			} catch (error) {
				if (error instanceof KernelError) throw error;
				throw new KernelError("UNAVAILABLE", `Could not ${label}: ${errorText(error)}`);
			}
		}

		/**
		 * Returns one chat's own `ChatStats` (never containing `children`), using the
		 * derived cache and coalescing concurrent fetches. Returns `undefined` when
		 * the server no longer has the session.
		 */
		async function getOwnChatStats(
			client: KiloChatClient,
			chatId: string,
			prefetchedSession?: SessionDetail,
		): Promise<ChatStats | undefined> {
			const currentTime = now();
			pruneExpired(currentTime);
			const cached = cache.get(chatId);
			if (cached && currentTime < cached.expiresAt) {
				return cached.stats;
			}

			const gen = generationOf(chatId);
			const running = inflight.get(chatId);
			if (running && running.generation === gen) {
				return running.promise;
			}

			const promise = (async (): Promise<ChatStats | undefined> => {
				const summary = conversations.chatSummary(chatId);
				let session: SessionDetail | undefined = prefetchedSession;
				let messages: readonly SessionMessageEntry[] | undefined;

				if (session) {
					const dir = summary?.directory ?? session.directory ?? undefined;
					messages = await serverCall("read session messages", () =>
						client.sessionMessages(chatId, dir),
					);
					if (messages === undefined) return undefined;
				} else if (summary?.directory) {
					const dir = summary.directory;
					const [fetchedSession, fetchedMessages] = await Promise.all([
						serverCall("read session details", () => client.sessionSummary(chatId, dir)),
						serverCall("read session messages", () => client.sessionMessages(chatId, dir)),
					]);
					if (!fetchedSession || fetchedMessages === undefined) return undefined;
					session = fetchedSession;
					messages = fetchedMessages;
				} else {
					const fetchedSession = await serverCall("read session details", () =>
						client.sessionSummary(chatId),
					);
					if (!fetchedSession) return undefined;
					session = fetchedSession;
					const dir = fetchedSession.directory ?? undefined;
					messages = await serverCall("read session messages", () =>
						client.sessionMessages(chatId, dir),
					);
					if (messages === undefined) return undefined;
				}

				// Re-read summary after awaits so status reflects the latest event state.
				const latestSummary = conversations.chatSummary(chatId) ?? summary;
				const computedAt = now();
				const stats = deriveChatStats({
					chatId,
					session,
					summary: latestSummary,
					messages,
					models: readModels(),
					computedAt,
				});

				if (!disposed && generationOf(chatId) === gen) {
					cache.set(chatId, { stats, expiresAt: computedAt + idleTtlMs });
				}
				return stats;
			})().finally(() => {
				if (inflight.get(chatId)?.promise === promise) {
					inflight.delete(chatId);
				}
				if (!cache.has(chatId) && !inflight.has(chatId)) {
					generations.delete(chatId);
				}
			});

			inflight.set(chatId, { promise, generation: gen });
			return promise;
		}

		async function loadChildren(
			client: KiloChatClient,
			parentId: string,
			parentDirectory: string | null,
			depth: number,
			visited: Set<string>,
			budget: TraversalBudget,
		): Promise<ChatStats[]> {
			if (depth >= MAX_SUBAGENT_DEPTH || budget.remaining <= 0) {
				return [];
			}

			const dir = parentDirectory ?? undefined;
			const rawChildren = await serverCall("list child sessions", () =>
				client.sessionChildren(parentId, dir),
			);
			if (!rawChildren || rawChildren.length === 0) return [];

			const ordered = [...rawChildren].sort(
				(a, b) => a.time.created - b.time.created || compareStrings(a.id, b.id),
			);

			const result: ChatStats[] = [];
			for (const child of ordered) {
				if (budget.remaining <= 0) break;
				if (visited.has(child.id)) continue;
				visited.add(child.id);
				budget.remaining -= 1;

				const ownStats = await getOwnChatStats(client, child.id, child);
				if (!ownStats) {
					budget.remaining += 1;
					continue;
				}

				const grandchildren = await loadChildren(
					client,
					child.id,
					ownStats.directory ?? parentDirectory,
					depth + 1,
					visited,
					budget,
				);
				result.push({ ...ownStats, children: grandchildren });
			}
			return result;
		}

		function emitUpdatedThrottled(chatId: string): void {
			if (disposed) return;
			const currentTime = now();
			let state = throttles.get(chatId);
			if (!state) {
				state = { lastEmittedAt: Number.NEGATIVE_INFINITY, timer: undefined };
				throttles.set(chatId, state);
			}
			const elapsed = currentTime - state.lastEmittedAt;
			if (elapsed >= throttleMs) {
				if (state.timer !== undefined) {
					clearTimeout(state.timer);
					state.timer = undefined;
				}
				state.lastEmittedAt = currentTime;
				ctx.emit("updated", { chatId });
				return;
			}
			if (state.timer === undefined) {
				const delay = Math.max(0, throttleMs - elapsed);
				state.timer = setTimeout(() => {
					state.timer = undefined;
					if (disposed) return;
					state.lastEmittedAt = now();
					ctx.emit("updated", { chatId });
				}, delay);
			}
		}

		function notifyAncestors(chatId: string, explicitParentId?: string): void {
			const seen = new Set<string>([chatId]);
			let parentId: string | null | undefined =
				explicitParentId ?? conversations.chatSummary(chatId)?.parentId;
			let depth = 0;
			while (parentId && !seen.has(parentId) && depth < MAX_SUBAGENT_DEPTH * 2) {
				seen.add(parentId);
				emitUpdatedThrottled(parentId);
				parentId = conversations.chatSummary(parentId)?.parentId;
				depth += 1;
			}
		}

		function invalidateChat(chatId: string, deleted: boolean): void {
			if (inflight.has(chatId)) {
				generations.set(chatId, (generations.get(chatId) ?? 0) + 1);
			} else {
				generations.delete(chatId);
			}
			cache.delete(chatId);
			if (deleted) {
				const state = throttles.get(chatId);
				if (state?.timer !== undefined) {
					clearTimeout(state.timer);
					state.timer = undefined;
				}
				throttles.delete(chatId);
				ctx.emit("updated", { chatId });
				return;
			}
			emitUpdatedThrottled(chatId);
		}

		return {
			initialState: {},
			methods: {
				async chatStats({ chatId, includeSubagents }) {
					const client = await connectClient();
					const ownStats = await getOwnChatStats(client, chatId);
					if (!ownStats) {
						throw new KernelError("NOT_FOUND", `Chat ${chatId} was not found.`);
					}
					if (!includeSubagents) {
						return ownStats;
					}
					const visited = new Set<string>([chatId]);
					const budget: TraversalBudget = { remaining: MAX_SESSIONS_TOTAL - 1 };
					const children = await loadChildren(
						client,
						chatId,
						ownStats.directory,
						0,
						visited,
						budget,
					);
					return { ...ownStats, children };
				},

				async workSessionStats({ workSessionId, includeSubagents }): Promise<WorkSessionStats> {
					ensureServerReady();
					const chatsState = ctx.domainObjects.get(Chats)?.getState();
					if (!chatsState || !chatsState.ready) {
						throw new KernelError("UNAVAILABLE", "Kilo chats are not ready.");
					}
					const client = await connectClient();

					const roots = Object.values(chatsState.chats)
						.filter((chat) => chat.workSessionId === workSessionId && chat.parentId === null)
						.sort((a, b) => a.createdAt - b.createdAt || compareStrings(a.id, b.id));

					if (roots.length === 0) {
						return {
							workSessionId,
							chats: [],
							totals: aggregateStats([]),
							computedAt: now(),
						};
					}

					const visited = new Set<string>();
					const budget: TraversalBudget = { remaining: MAX_SESSIONS_TOTAL };
					const chats: ChatStats[] = [];

					for (const root of roots) {
						if (budget.remaining <= 0) break;
						if (visited.has(root.id)) continue;
						visited.add(root.id);
						budget.remaining -= 1;

						const ownStats = await getOwnChatStats(client, root.id);
						if (!ownStats) {
							budget.remaining += 1;
							continue;
						}

						if (includeSubagents) {
							const children = await loadChildren(
								client,
								root.id,
								ownStats.directory,
								0,
								visited,
								budget,
							);
							chats.push({ ...ownStats, children });
						} else {
							chats.push(ownStats);
						}
					}

					return {
						workSessionId,
						chats,
						totals: aggregateStats(chats),
						computedAt: now(),
					};
				},
			},
			start() {
				const unsubscribeEvents = conversations.onServerEvent((event) => {
					const affected = affectedChatIdsFromEvent(event);
					if (affected.length === 0) return;
					pruneExpired(now());
					const isDeleted = event.type === "session.deleted";
					const info = asRecord(event.properties.info);
					const eventParentId =
						event.type === "session.created" ||
						event.type === "session.updated" ||
						event.type === "session.deleted"
							? asNonEmptyString(info?.parentID)
							: undefined;
					const primaryId = affected[0];
					if (primaryId) {
						invalidateChat(primaryId, isDeleted);
						notifyAncestors(primaryId, eventParentId);
					}
				});

				ctx.domainObjects.track(KiloServer, {
					added(handle) {
						handle.subscribe((status) => {
							if (status.status !== "ready") {
								invalidateAll();
							}
						});
					},
					removed() {
						invalidateAll();
					},
				});

				ctx.onDispose(() => {
					disposed = true;
					unsubscribeEvents();
					for (const state of throttles.values()) {
						if (state.timer !== undefined) clearTimeout(state.timer);
					}
					throttles.clear();
					cache.clear();
					inflight.clear();
					generations.clear();
				});
			},
		};
	});
}
