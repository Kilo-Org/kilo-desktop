import { afterEach, describe, expect, it, vi } from "vitest";

import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";
import { testPlugin } from "@kilo-desktop/kernel/testing";

import {
	Chats,
	KiloServer,
	SessionInfo,
	type ChatStats,
	type ChatSummary,
	type ModelInfo,
} from "../../contracts";
import { bootAgent, cleanUpAgents, eventually } from "../../test/agent/boot";
import { desktopChat, FakeKiloChats } from "../../test/agent/fake-kilo-chats";
import type { SessionDetail, SessionMessageEntry } from "./conversations";
import { aggregateStats, deriveChatStats } from "./session-info";

afterEach(async () => {
	vi.useRealTimers();
	await cleanUpAgents();
});

function makeSummary(overrides: Partial<ChatSummary> = {}): ChatSummary {
	return {
		id: "ses_1",
		title: "Implement feature",
		directory: "/projects/app",
		parentId: null,
		workSessionId: "ws_1",
		workspaceId: "wsp_1",
		worktreeBranch: null,
		workspaceFolders: [],
		createdAt: 1_000,
		updatedAt: 2_000,
		activity: {
			status: "idle",
			pendingPermissionIds: [],
			pendingQuestionIds: [],
		},
		...overrides,
	};
}

function makeSessionDetail(overrides: Partial<SessionDetail> = {}): SessionDetail {
	return {
		id: "ses_1",
		title: "Session Title",
		directory: "/projects/app",
		parentID: null,
		metadata: { "kilo-desktop": { workSessionId: "ws_1" } },
		time: { created: 1_000, updated: 2_000 },
		...overrides,
	};
}

function makeModel(modelId: string, aiProviderId: string, contextWindow?: number): ModelInfo {
	return {
		aiProviderId,
		modelId,
		name: modelId,
		variants: [],
		attachments: false,
		reasoning: false,
		free: false,
		byok: false,
		...(contextWindow !== undefined ? { contextWindow } : {}),
	};
}

function stampedChat(input: {
	id: string;
	workSessionId: string;
	title?: string;
	parentId?: string | null;
	createdAt?: number;
}) {
	return desktopChat(input.id, {
		...(input.title !== undefined ? { title: input.title } : {}),
		...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
		...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
		metadata: { "kilo-desktop": { workSessionId: input.workSessionId, workspaceId: "w1" } },
	});
}

function consumerPlugin(id: string, onRegister: (sdk: PluginSdk) => void) {
	return testPlugin(id, {
		entry: {
			register: (sdk) => {
				onRegister(sdk);
			},
		},
	});
}

async function waitForChatsReady(coreSdk: PluginSdk): Promise<void> {
	await eventually(() => {
		expect(coreSdk.domainObjects.get(KiloServer)?.getState().status).toBe("ready");
		expect(coreSdk.domainObjects.get(Chats)?.getState().ready).toBe(true);
	});
}

describe("deriveChatStats", () => {
	it("aggregates usage, tokens (ignoring wire total), turns, requests and model sorting (cost desc then tokens desc)", () => {
		const messages: SessionMessageEntry[] = [
			{ info: { role: "user", time: { created: 1_000 } }, parts: [{ type: "text" }] },
			// Hidden compaction and synthetic/ignored user messages must not inflate turns
			{
				info: { role: "user", time: { created: 1_050 } },
				parts: [{ type: "compaction", auto: true }],
			},
			{
				info: { role: "user", time: { created: 1_060 } },
				parts: [{ type: "text", synthetic: true }],
			},
			{
				info: { role: "user", time: { created: 1_070 } },
				parts: [{ type: "text", ignored: true }],
			},
			// Inserted in reverse sort order: cheapest first, then equal-cost lower tokens, then equal-cost higher tokens, then highest cost
			{
				info: {
					role: "assistant",
					providerID: "google",
					modelID: "gemini-flash",
					agent: "code",
					cost: 0.125,
					time: { created: 1_100, completed: 1_200 },
					tokens: { input: 500, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
				},
				parts: [],
			},
			{
				info: {
					role: "assistant",
					providerID: "openai",
					modelID: "gpt-5",
					agent: "architect",
					cost: 0.25,
					time: { created: 2_100, completed: 2_600 },
					tokens: {
						input: 300,
						output: 100,
						reasoning: 0,
						cache: { read: 0, write: 0 },
					},
				},
				parts: [],
			},
			// Real user message with both a normal text part and a synthetic part still counts as 1 turn
			{
				info: { role: "user", time: { created: 2_800 } },
				parts: [{ type: "text" }, { type: "text", synthetic: true }],
			},
			{
				info: {
					role: "assistant",
					providerID: "anthropic",
					modelID: "claude-sonnet",
					agent: "code",
					variant: "high",
					cost: 0.125,
					time: { created: 3_000, completed: 3_200 },
					tokens: {
						total: 999_999, // untrusted wire total must be ignored
						input: 100,
						output: 50,
						reasoning: 25,
						cache: { read: 200, write: 10 },
					},
				},
				parts: [],
			},
			{
				info: {
					role: "assistant",
					providerID: "anthropic",
					modelID: "claude-sonnet",
					agent: "code",
					cost: 0.125,
					time: { created: 3_300, completed: 3_500 },
					tokens: {
						input: 500,
						output: 100,
						reasoning: 50,
						cache: { read: 0, write: 0 },
					},
				},
				parts: [],
			},
			{
				info: {
					role: "assistant",
					providerID: "anthropic",
					modelID: "claude-opus",
					agent: "code",
					cost: 0.5,
					time: { created: 4_000, completed: 4_200 },
					tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
				},
				parts: [],
			},
		];

		const stats = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages,
			models: {
				"anthropic/claude-opus": { contextWindow: 200_000 },
			},
			computedAt: 5_000,
		});

		expect(stats.usage.turns).toBe(2);
		expect(stats.usage.requests).toBe(5);
		expect(stats.usage.cost).toBe(1.125);
		expect(stats.usage.tokens).toEqual({
			input: 1_500,
			output: 400,
			reasoning: 75,
			cacheRead: 200,
			cacheWrite: 10,
			total: 2_185,
		});

		// Sorted: claude-opus (cost 0.5), then claude-sonnet (cost 0.25, tokens 1035),
		// then gpt-5 (cost 0.25, tokens 400), then gemini-flash (cost 0.125).
		expect(stats.usage.models.map((m) => `${m.providerID}/${m.modelID}`)).toEqual([
			"anthropic/claude-opus",
			"anthropic/claude-sonnet",
			"openai/gpt-5",
			"google/gemini-flash",
		]);
		expect(stats.usage.models[1]).toEqual({
			providerID: "anthropic",
			modelID: "claude-sonnet",
			requests: 2,
			cost: 0.25,
			tokens: {
				input: 600,
				output: 150,
				reasoning: 75,
				cacheRead: 200,
				cacheWrite: 10,
				total: 1_035,
			},
		});
		expect(stats.usage.models[2]).toEqual({
			providerID: "openai",
			modelID: "gpt-5",
			requests: 1,
			cost: 0.25,
			tokens: { input: 300, output: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 400 },
		});
	});

	it("computes context used, window and percent, handling unknown/zero windows and empty messages", () => {
		const messages: SessionMessageEntry[] = [
			{
				info: {
					role: "assistant",
					providerID: "anthropic",
					modelID: "claude-sonnet",
					time: { created: 1_000, completed: 1_200 },
					tokens: {
						input: 10_000,
						output: 5_000,
						reasoning: 5_000,
						cache: { read: 20_000, write: 10_000 },
					},
				},
				parts: [],
			},
			{
				// Newer assistant message with 0 tokens (e.g. failed before usage) must not shadow previous non-zero
				info: {
					role: "assistant",
					providerID: "openai",
					modelID: "gpt-5",
					time: { created: 2_000, completed: 2_100 },
					tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
				},
				parts: [],
			},
		];

		const withKnownWindow = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages,
			models: { "anthropic/claude-sonnet": { contextWindow: 200_000 } },
			computedAt: 3_000,
		});
		expect(withKnownWindow.context).toEqual({
			used: 50_000,
			window: 200_000,
			percent: 25,
		});

		const withUnknownWindow = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages,
			models: {},
			computedAt: 3_000,
		});
		expect(withUnknownWindow.context).toEqual({
			used: 50_000,
			window: null,
			percent: null,
		});

		const withZeroWindow = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages,
			models: { "anthropic/claude-sonnet": { contextWindow: 0 } },
			computedAt: 3_000,
		});
		expect(withZeroWindow.context).toEqual({
			used: 50_000,
			window: 0,
			percent: null,
		});

		const withNoTokens = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages: [],
			models: { "anthropic/claude-sonnet": { contextWindow: 200_000 } },
			computedAt: 3_000,
		});
		expect(withNoTokens.context).toEqual({ used: 0, window: null, percent: null });
	});

	it("derives speed from metrics.generation and elapsed fallback, ignoring non-positive elapsed steps", () => {
		const messages: SessionMessageEntry[] = [
			{
				info: { role: "assistant", time: { created: 1_000, completed: 3_000 } },
				parts: [
					{
						type: "step-finish",
						tokens: { output: 100, reasoning: 50 },
						time: { start: 1_000, end: 3_000, elapsed: 2_000 },
						metrics: { generation: 88.5 },
					},
					{
						// elapsed <= 0 must be ignored
						type: "step-finish",
						tokens: { output: 999, reasoning: 0 },
						time: { start: 3_000, end: 3_000, elapsed: 0 },
					},
					{
						// negative elapsed via start/end must be ignored
						type: "step-finish",
						tokens: { output: 500, reasoning: 0 },
						time: { start: 3_500, end: 3_000 },
					},
				],
			},
			{
				info: { role: "assistant", time: { created: 4_000, completed: 8_000 } },
				parts: [
					{
						// No metrics.generation and no time.elapsed -> fallback to end - start = 4000ms
						type: "step-finish",
						tokens: { output: 200, reasoning: 100 },
						time: { start: 4_000, end: 8_000 },
					},
				],
			},
		];

		const stats = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages,
			models: {},
			computedAt: 9_000,
		});

		// Last step is the newer message (at 8_000): 300 tokens / 4s = 75 tok/s
		expect(stats.speed.lastStep).toEqual({
			tokensPerSecond: 75,
			generatedTokens: 300,
			elapsedMs: 4_000,
			at: 8_000,
		});
		// Average across both usable steps: (150 + 300) / ((2000 + 4000)/1000) = 450 / 6 = 75 tok/s
		expect(stats.speed.average).toEqual({
			tokensPerSecond: 75,
			generatedTokens: 450,
			elapsedMs: 6_000,
		});

		// When the newest step carries server-computed metrics.generation, use it verbatim
		const providerMetricStats = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages: [messages[0]!],
			models: {},
			computedAt: 9_000,
		});
		expect(providerMetricStats.speed.lastStep).toEqual({
			tokensPerSecond: 88.5,
			generatedTokens: 150,
			elapsedMs: 2_000,
			at: 3_000,
		});

		// No usable steps -> both null
		const noStepStats = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages: [
				{
					info: { role: "assistant", time: { created: 1_000 } },
					parts: [{ type: "step-finish", tokens: { output: 50 }, time: { elapsed: 0 } }],
				},
			],
			models: {},
			computedAt: 9_000,
		});
		expect(noStepStats.speed).toEqual({ lastStep: null, average: null });
	});

	it("counts compactions (auto, manual, overflow), active flag and lastAt", () => {
		const messages: SessionMessageEntry[] = [
			{
				info: { role: "user", time: { created: 1_000 } },
				parts: [{ type: "compaction", auto: true, overflow: true }],
			},
			{
				info: { role: "user", time: { created: 2_500 } },
				parts: [{ type: "compaction", auto: false }],
			},
			{
				info: { role: "assistant", time: { created: 3_000, completed: 3_800 } },
				parts: [{ type: "compaction", auto: true, overflow: false }],
			},
		];

		const stats = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail({ time: { created: 1_000, updated: 4_000, compacting: 3_900 } }),
			summary: makeSummary(),
			messages,
			models: {},
			computedAt: 5_000,
		});

		expect(stats.compactions).toEqual({
			total: 3,
			auto: 2,
			manual: 1,
			overflow: 1,
			active: true,
			lastAt: 3_800,
		});
	});

	it("aggregates tool calls, running states, errors and deterministic byTool ordering", () => {
		const messages: SessionMessageEntry[] = [
			{
				info: { role: "assistant", time: { created: 1_000 } },
				parts: [
					{
						type: "tool",
						tool: "read",
						state: { status: "completed", time: { start: 1_010, end: 1_020 } },
					},
					{
						type: "tool",
						tool: "bash",
						state: { status: "error", time: { start: 1_030, end: 1_040 } },
					},
					{ type: "tool", tool: "bash", state: { status: "running", time: { start: 1_050 } } },
					{ type: "tool", tool: "edit", state: { status: "pending" } },
					{ type: "tool", tool: "grep", state: { status: "completed" } },
					{ type: "tool", tool: "read", state: { status: "completed" } },
				],
			},
		];

		const stats = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages,
			models: {},
			computedAt: 2_000,
		});

		expect(stats.toolCalls).toEqual({
			total: 6,
			running: 2,
			errors: 1,
			byTool: [
				{ name: "bash", count: 2, errors: 1 },
				{ name: "read", count: 2, errors: 0 },
				{ name: "edit", count: 1, errors: 0 },
				{ name: "grep", count: 1, errors: 0 },
			],
		});
	});

	it("tracks assistant errors excluding MessageAbortedError and caps error messages at 500 chars", () => {
		const longMsg = "E".repeat(650);
		const messages: SessionMessageEntry[] = [
			{
				info: {
					role: "assistant",
					time: { created: 1_000, completed: 1_100 },
					error: { name: "APIError", data: { message: "Rate limit exceeded" } },
				},
				parts: [],
			},
			{
				info: {
					role: "assistant",
					time: { created: 2_000, completed: 2_100 },
					error: { name: "MessageAbortedError", data: { message: "User cancelled" } },
				},
				parts: [],
			},
			{
				info: {
					role: "assistant",
					time: { created: 3_000, completed: 3_200 },
					error: { name: "UnknownError", data: { message: longMsg } },
				},
				parts: [],
			},
		];

		const stats = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages,
			models: {},
			computedAt: 4_000,
		});

		expect(stats.errors.failedRequests).toBe(2);
		expect(stats.errors.last?.at).toBe(3_200);
		expect(stats.errors.last?.message.length).toBe(500);
		expect(stats.errors.last?.message.endsWith("…")).toBe(true);

		// Falls back to error.name when data.message is missing
		const nameOnly = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail(),
			summary: makeSummary(),
			messages: [
				{
					info: {
						role: "assistant",
						time: { created: 1_500 },
						error: { name: "MessageOutputLengthError", data: {} },
					},
					parts: [],
				},
			],
			models: {},
			computedAt: 4_000,
		});
		expect(nameOnly.errors).toEqual({
			failedRequests: 1,
			last: { message: "MessageOutputLengthError", at: 1_500 },
		});
	});

	it("resolves identity and timestamps from summary when tracked, or session fields when untracked", () => {
		const untracked = deriveChatStats({
			chatId: "ses_untracked",
			session: makeSessionDetail({
				id: "ses_untracked",
				title: "Untracked",
				directory: "/projects/other",
				parentID: "ses_parent",
				metadata: { "kilo-desktop": { workSessionId: "ws_meta" } },
				agent: "plan",
				model: { id: "claude-opus", providerID: "anthropic", variant: "max" },
				time: { created: 500, updated: 900 },
			}),
			summary: undefined,
			messages: [],
			models: {},
			computedAt: 1_000,
		});

		expect(untracked).toMatchObject({
			chatId: "ses_untracked",
			title: "Untracked",
			directory: "/projects/other",
			workSessionId: "ws_meta",
			parentId: "ses_parent",
			status: "unknown",
			agent: "plan",
			model: { providerID: "anthropic", modelID: "claude-opus", variant: "max" },
			startedAt: 500,
			lastActivityAt: 900,
		});

		const tracked = deriveChatStats({
			chatId: "ses_1",
			session: makeSessionDetail({
				agent: "plan",
				model: { id: "old", providerID: "anthropic" },
				time: { created: 100, updated: 200 },
			}),
			summary: makeSummary({
				title: "Tracked Title",
				activity: { status: "retry", pendingPermissionIds: [], pendingQuestionIds: [] },
			}),
			messages: [
				{ info: { role: "user", time: { created: 1_000 } }, parts: [] },
				{
					info: {
						role: "assistant",
						agent: "code",
						providerID: "openai",
						modelID: "gpt-5",
						variant: "medium",
						time: { created: 1_100, completed: 1_200 },
					},
					parts: [
						{
							type: "tool",
							tool: "read",
							state: { status: "completed", time: { start: 1_150, end: 1_500 } },
						},
					],
				},
			],
			models: {},
			computedAt: 2_000,
		});

		expect(tracked).toMatchObject({
			title: "Tracked Title",
			status: "retry",
			agent: "code",
			model: { providerID: "openai", modelID: "gpt-5", variant: "medium" },
			startedAt: 1_000,
			lastActivityAt: 1_500,
		});
	});
});

describe("kilo.core/session-info domain object", () => {
	it("returns single-chat stats without folding subagents, and populates children only when includeSubagents is true", async () => {
		const fakeChats = new FakeKiloChats();
		fakeChats.chats = [
			stampedChat({ id: "ses_root", workSessionId: "ws_1", title: "Root", createdAt: 1_000 }),
			stampedChat({
				id: "ses_child",
				parentId: "ses_root",
				workSessionId: "ws_1",
				title: "Subagent 1",
				createdAt: 1_500,
			}),
			stampedChat({
				id: "ses_grandchild",
				parentId: "ses_child",
				workSessionId: "ws_1",
				title: "Subagent 2",
				createdAt: 1_800,
			}),
		];
		fakeChats.sessionMessagesById = {
			ses_root: [
				{ info: { role: "user", time: { created: 1_000 } }, parts: [] },
				{
					info: {
						role: "assistant",
						providerID: "anthropic",
						modelID: "claude-sonnet",
						cost: 0.1,
						time: { created: 1_100, completed: 1_200 },
						tokens: { input: 1_000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
					},
					parts: [],
				},
			],
			ses_child: [
				{ info: { role: "user", time: { created: 1_500 } }, parts: [] },
				{
					info: {
						role: "assistant",
						providerID: "openai",
						modelID: "gpt-5",
						cost: 0.05,
						time: { created: 1_550, completed: 1_650 },
						tokens: { input: 500, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
					},
					parts: [],
				},
			],
			ses_grandchild: [
				{ info: { role: "user", time: { created: 1_800 } }, parts: [] },
				{
					info: {
						role: "assistant",
						providerID: "openai",
						modelID: "gpt-5",
						cost: 0.02,
						time: { created: 1_850, completed: 1_900 },
						tokens: { input: 200, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
					},
					parts: [],
				},
			],
		};

		const booted = await bootAgent({
			chats: fakeChats,
			models: {
				"anthropic/claude-sonnet": makeModel("claude-sonnet", "anthropic", 200_000),
			},
		});
		await waitForChatsReady(booted.coreSdk);

		const sessionInfo = booted.coreSdk.domainObjects.get(SessionInfo)!;

		const solo = await sessionInfo.methods.chatStats({ chatId: "ses_root" });
		expect(solo.chatId).toBe("ses_root");
		expect(solo.usage.cost).toBeCloseTo(0.1, 10);
		expect(solo.usage.tokens.total).toBe(1_200);
		expect(solo.context).toEqual({ used: 1_200, window: 200_000, percent: 0.6 });
		expect("children" in solo).toBe(false);

		const withSubagents = await sessionInfo.methods.chatStats({
			chatId: "ses_root",
			includeSubagents: true,
		});
		// Parent's own stats must remain strictly its own transcript
		expect(withSubagents.usage.cost).toBeCloseTo(0.1, 10);
		expect(withSubagents.usage.tokens.total).toBe(1_200);
		expect(withSubagents.children).toHaveLength(1);
		expect(withSubagents.children?.[0]?.chatId).toBe("ses_child");
		expect(withSubagents.children?.[0]?.usage.cost).toBeCloseTo(0.05, 10);
		expect(withSubagents.children?.[0]?.children).toHaveLength(1);
		expect(withSubagents.children?.[0]?.children?.[0]?.chatId).toBe("ses_grandchild");
		expect(withSubagents.children?.[0]?.children?.[0]?.usage.cost).toBeCloseTo(0.02, 10);
	});

	it("returns per-root-chat rows in workSessionStats (oldest first), exact aggregate totals, empty zeros for unstamped work sessions, and skips deleted chats", async () => {
		const fakeChats = new FakeKiloChats();
		fakeChats.chats = [
			stampedChat({ id: "ses_b", workSessionId: "ws_1", title: "Second", createdAt: 2_000 }),
			stampedChat({ id: "ses_a", workSessionId: "ws_1", title: "First", createdAt: 1_000 }),
			stampedChat({ id: "ses_deleted", workSessionId: "ws_1", title: "Gone", createdAt: 1_500 }),
			stampedChat({
				id: "ses_sub",
				parentId: "ses_a",
				workSessionId: "ws_1",
				title: "Subagent",
				createdAt: 1_200,
			}),
		];
		fakeChats.deletedSessionIds.add("ses_deleted");
		fakeChats.sessionMessagesById = {
			ses_a: [
				{ info: { role: "user", time: { created: 1_000 } }, parts: [] },
				{
					info: {
						role: "assistant",
						providerID: "anthropic",
						modelID: "claude-sonnet",
						cost: 0.1,
						time: { created: 1_050, completed: 1_150 },
						tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
					},
					parts: [
						{ type: "step-finish", tokens: { output: 50, reasoning: 0 }, time: { elapsed: 1_000 } },
						{ type: "tool", tool: "read", state: { status: "completed" } },
					],
				},
			],
			ses_sub: [
				{ info: { role: "user", time: { created: 1_200 } }, parts: [] },
				{
					info: {
						role: "assistant",
						providerID: "anthropic",
						modelID: "claude-sonnet",
						cost: 0.04,
						time: { created: 1_250, completed: 1_350 },
						tokens: { input: 40, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
					},
					parts: [
						{ type: "step-finish", tokens: { output: 20, reasoning: 0 }, time: { elapsed: 500 } },
						{ type: "tool", tool: "grep", state: { status: "error" } },
					],
				},
			],
			ses_b: [
				{ info: { role: "user", time: { created: 2_000 } }, parts: [] },
				{
					info: {
						role: "assistant",
						providerID: "openai",
						modelID: "gpt-5",
						cost: 0.2,
						time: { created: 2_100, completed: 2_300 },
						tokens: { input: 200, output: 100, reasoning: 50, cache: { read: 0, write: 0 } },
					},
					parts: [
						{
							type: "step-finish",
							tokens: { output: 100, reasoning: 50 },
							time: { elapsed: 1_500 },
						},
						{ type: "compaction", auto: true, overflow: false },
					],
				},
			],
		};

		const booted = await bootAgent({ chats: fakeChats });
		await waitForChatsReady(booted.coreSdk);
		const sessionInfo = booted.coreSdk.domainObjects.get(SessionInfo)!;

		// Without subagents: only root chats, oldest first, deleted chat skipped, no children property
		const rootsOnly = await sessionInfo.methods.workSessionStats({ workSessionId: "ws_1" });
		expect(rootsOnly.chats.map((c) => c.chatId)).toEqual(["ses_a", "ses_b"]);
		expect(rootsOnly.chats.every((c) => !("children" in c))).toBe(true);
		expect(rootsOnly.totals).toEqual(aggregateStats(rootsOnly.chats));
		expect(rootsOnly.totals.usage.cost).toBeCloseTo(0.3, 10);
		expect(rootsOnly.totals.usage.tokens.total).toBe(500);

		// With subagents: subagent appears only under ses_a.children and totals includes it
		const withSubs = await sessionInfo.methods.workSessionStats({
			workSessionId: "ws_1",
			includeSubagents: true,
		});
		expect(withSubs.chats.map((c) => c.chatId)).toEqual(["ses_a", "ses_b"]);
		expect(withSubs.chats[0]?.children?.map((c) => c.chatId)).toEqual(["ses_sub"]);
		expect(withSubs.chats[1]?.children).toEqual([]);
		expect(withSubs.totals).toEqual(aggregateStats(withSubs.chats));
		expect(withSubs.totals.usage.cost).toBeCloseTo(0.34, 10);
		expect(withSubs.totals.usage.tokens.total).toBe(560);
		expect(withSubs.totals.toolCalls.total).toBe(2);
		expect(withSubs.totals.toolCalls.errors).toBe(1);
		expect(withSubs.totals.compactions.total).toBe(1);

		// Deleted chat queried directly via chatStats throws NOT_FOUND
		await expect(sessionInfo.methods.chatStats({ chatId: "ses_deleted" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});

		// Work session with no stamped chats returns empty chats + zero totals (NOT NOT_FOUND)
		const emptyWs = await sessionInfo.methods.workSessionStats({ workSessionId: "ws_unknown" });
		expect(emptyWs.workSessionId).toBe("ws_unknown");
		expect(emptyWs.chats).toEqual([]);
		expect(emptyWs.totals).toEqual({
			usage: {
				cost: 0,
				tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				turns: 0,
				requests: 0,
				models: [],
			},
			speed: { lastStep: null, average: null },
			compactions: { total: 0, auto: 0, manual: 0, overflow: 0, active: false, lastAt: null },
			toolCalls: { total: 0, running: 0, errors: 0, byTool: [] },
			errors: { failedRequests: 0, last: null },
		});
	});

	it("caches derived stats, coalesces concurrent reads, invalidates on server events and throttles updated events to <= 2/s", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const fakeChats = new FakeKiloChats();
		fakeChats.chats = [stampedChat({ id: "ses_1", workSessionId: "ws_1" })];
		fakeChats.sessionMessagesById = {
			ses_1: [
				{ info: { role: "user", time: { created: 1_000 } }, parts: [] },
				{
					info: {
						role: "assistant",
						providerID: "anthropic",
						modelID: "claude-sonnet",
						cost: 0.05,
						time: { created: 1_100, completed: 1_200 },
						tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
					},
					parts: [],
				},
			],
		};

		const booted = await bootAgent({ chats: fakeChats });
		await waitForChatsReady(booted.coreSdk);
		const sessionInfo = booted.coreSdk.domainObjects.get(SessionInfo)!;

		const updatedEvents: string[] = [];
		sessionInfo.on("updated", ({ chatId }) => {
			updatedEvents.push(chatId);
		});

		// Coalescing concurrent calls onto one fetch
		const release = fakeChats.hold("sessionMessages");
		const p1 = sessionInfo.methods.chatStats({ chatId: "ses_1" });
		const p2 = sessionInfo.methods.chatStats({ chatId: "ses_1" });
		await eventually(() => {
			expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_1")).length).toBe(1);
		});
		release();
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toEqual(r2);
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_1")).length).toBe(1);

		// Repeat call within TTL hits cache
		await sessionInfo.methods.chatStats({ chatId: "ses_1" });
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_1")).length).toBe(1);

		// Streaming text deltas do not invalidate derived stats or trigger full refetches
		fakeChats.push({ type: "message.part.delta", properties: { sessionID: "ses_1", delta: "a" } });
		fakeChats.push({ type: "message.part.delta", properties: { sessionID: "ses_1", delta: "b" } });
		await sessionInfo.methods.chatStats({ chatId: "ses_1" });
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_1")).length).toBe(1);
		expect(updatedEvents).toEqual([]);

		// Burst of stats-affecting server events invalidates cache immediately and throttles `updated` emissions
		fakeChats.sessionMessagesById.ses_1 = [
			...fakeChats.sessionMessagesById.ses_1!,
			{
				info: {
					role: "assistant",
					providerID: "anthropic",
					modelID: "claude-sonnet",
					cost: 0.05,
					time: { created: 2_100, completed: 2_200 },
					tokens: { input: 200, output: 40, reasoning: 0, cache: { read: 0, write: 0 } },
				},
				parts: [],
			},
		];
		fakeChats.push({ type: "message.part.updated", properties: { part: { sessionID: "ses_1" } } });
		fakeChats.push({ type: "message.updated", properties: { sessionID: "ses_1" } });
		fakeChats.push({ type: "session.status", properties: { sessionID: "ses_1" } });

		// Leading edge emitted once for the burst
		await eventually(() => {
			expect(updatedEvents).toEqual(["ses_1"]);
		});

		// Cache was invalidated immediately so next read fetches fresh data
		const refreshed = await sessionInfo.methods.chatStats({ chatId: "ses_1" });
		expect(refreshed.usage.requests).toBe(2);
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_1")).length).toBe(2);

		// Trailing edge fires after 500ms window -> <= 2 emissions in the 1s window
		await vi.advanceTimersByTimeAsync(500);
		expect(updatedEvents).toEqual(["ses_1", "ses_1"]);

		// Advancing past the 10s idle TTL expires cache without any event
		await vi.advanceTimersByTimeAsync(10_001);
		await sessionInfo.methods.chatStats({ chatId: "ses_1" });
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_1")).length).toBe(3);
	});

	it("notifies tracked ancestors on subagent message updates without invalidating the parent's own cache", async () => {
		const fakeChats = new FakeKiloChats();
		fakeChats.chats = [
			stampedChat({ id: "ses_root", workSessionId: "ws_1", title: "Root", createdAt: 1_000 }),
			stampedChat({
				id: "ses_child",
				parentId: "ses_root",
				workSessionId: "ws_1",
				title: "Subagent",
				createdAt: 1_500,
			}),
		];
		fakeChats.sessionMessagesById = {
			ses_root: [],
			ses_child: [],
		};

		const booted = await bootAgent({ chats: fakeChats });
		await waitForChatsReady(booted.coreSdk);
		const sessionInfo = booted.coreSdk.domainObjects.get(SessionInfo)!;

		// Prime both caches
		await sessionInfo.methods.chatStats({ chatId: "ses_root", includeSubagents: true });
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_root")).length).toBe(1);
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_child")).length).toBe(1);

		const updatedEvents: string[] = [];
		sessionInfo.on("updated", ({ chatId }) => {
			updatedEvents.push(chatId);
		});

		fakeChats.push({ type: "message.updated", properties: { sessionID: "ses_child" } });
		await eventually(() => {
			expect(updatedEvents).toContain("ses_child");
			expect(updatedEvents).toContain("ses_root");
		});

		// Re-reading parent with includeSubagents reuses parent's cached own stats and refetches only child
		await sessionInfo.methods.chatStats({ chatId: "ses_root", includeSubagents: true });
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_root")).length).toBe(1);
		expect(fakeChats.reads.filter((r) => r.startsWith("sessionMessages ses_child")).length).toBe(2);
	});

	it("throws NOT_FOUND for unknown chatId, UNAVAILABLE when server isn't ready, and allows any installed plugin without caller restrictions", async () => {
		const fakeChats = new FakeKiloChats();
		fakeChats.chats = [stampedChat({ id: "ses_1", workSessionId: "ws_1" })];

		let thirdPartySdk: PluginSdk | undefined;
		const booted = await bootAgent({
			chats: fakeChats,
			plugins: [
				consumerPlugin("kilo.session-info", (sdk) => {
					thirdPartySdk = sdk;
				}),
			],
		});
		await waitForChatsReady(booted.coreSdk);

		// Arbitrary third-party plugin can call both methods and subscribe to events
		const thirdPartySessionInfo = thirdPartySdk!.domainObjects.get(SessionInfo)!;
		const stats: ChatStats = await thirdPartySessionInfo.methods.chatStats({ chatId: "ses_1" });
		expect(stats.chatId).toBe("ses_1");
		const wsStats = await thirdPartySessionInfo.methods.workSessionStats({
			workSessionId: "ws_1",
		});
		expect(wsStats.chats.map((c) => c.chatId)).toEqual(["ses_1"]);

		// Unknown chat throws NOT_FOUND
		await expect(
			thirdPartySessionInfo.methods.chatStats({ chatId: "ses_missing" }),
		).rejects.toSatisfy(
			(error: unknown) => error instanceof KernelError && error.code === "NOT_FOUND",
		);

		// Stop server -> both methods throw UNAVAILABLE
		await booted.server.stop();
		await eventually(() => {
			expect(booted.coreSdk.domainObjects.get(KiloServer)?.getState().status).toBe("stopped");
		});
		await expect(
			thirdPartySessionInfo.methods.chatStats({ chatId: "ses_1" }),
		).rejects.toMatchObject({ code: "UNAVAILABLE" });
		await expect(
			thirdPartySessionInfo.methods.workSessionStats({ workSessionId: "ws_1" }),
		).rejects.toMatchObject({ code: "UNAVAILABLE" });
	});

	it("scopes untracked chats by session.directory after session.get and enforces depth <= 4", async () => {
		const fakeChats = new FakeKiloChats();
		// Untracked chain of depth 0..5 (6 sessions); depth 5 must not be loaded
		for (let depth = 0; depth <= 5; depth += 1) {
			fakeChats.sessionDetailsById[`ses_d${depth}`] = {
				id: `ses_d${depth}`,
				title: `Depth ${depth}`,
				directory: "/projects/untracked",
				parentID: depth === 0 ? null : `ses_d${depth - 1}`,
				metadata: null,
				time: { created: 1_000 + depth, updated: 2_000 + depth },
			};
			fakeChats.sessionMessagesById[`ses_d${depth}`] = [];
		}

		const booted = await bootAgent({ chats: fakeChats });
		await waitForChatsReady(booted.coreSdk);
		const sessionInfo = booted.coreSdk.domainObjects.get(SessionInfo)!;

		const stats = await sessionInfo.methods.chatStats({
			chatId: "ses_d0",
			includeSubagents: true,
		});
		expect(stats.status).toBe("unknown");
		expect(stats.directory).toBe("/projects/untracked");

		// First lookup had no directory; follow-up messages used session.directory
		expect(fakeChats.reads).toContain("sessionSummary ses_d0 -");
		expect(fakeChats.reads).toContain("sessionMessages ses_d0 /projects/untracked");

		// Walk depth 0 -> 1 -> 2 -> 3 -> 4 -> stops (depth 5 excluded)
		let cursor = stats;
		for (let depth = 1; depth <= 4; depth += 1) {
			expect(cursor.children).toHaveLength(1);
			cursor = cursor.children![0]!;
			expect(cursor.chatId).toBe(`ses_d${depth}`);
		}
		expect(cursor.children).toEqual([]);
	});

	it("throws UNAVAILABLE from workSessionStats when Chats is not ready", async () => {
		const fakeChats = new FakeKiloChats();
		fakeChats.failList = true;

		const booted = await bootAgent({ chats: fakeChats });
		await eventually(() => {
			expect(booted.coreSdk.domainObjects.get(KiloServer)?.getState().status).toBe("ready");
		});
		expect(booted.coreSdk.domainObjects.get(Chats)?.getState().ready).toBe(false);

		const sessionInfo = booted.coreSdk.domainObjects.get(SessionInfo)!;
		await expect(
			sessionInfo.methods.workSessionStats({ workSessionId: "ws_1" }),
		).rejects.toMatchObject({ code: "UNAVAILABLE" });
	});
});
