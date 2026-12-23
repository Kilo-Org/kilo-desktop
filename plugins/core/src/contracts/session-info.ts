import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

export const tokenCountsSchema = z.object({
	input: z.number().nonnegative(),
	output: z.number().nonnegative(),
	reasoning: z.number().nonnegative(),
	cacheRead: z.number().nonnegative(),
	cacheWrite: z.number().nonnegative(),
	total: z.number().nonnegative(),
});
export type TokenCounts = z.output<typeof tokenCountsSchema>;

export const modelUsageStatsSchema = z.object({
	providerID: z.string(),
	modelID: z.string(),
	requests: z.number().int().nonnegative(),
	cost: z.number().nonnegative(),
	tokens: tokenCountsSchema,
});
export type ModelUsageStats = z.output<typeof modelUsageStatsSchema>;

export const usageStatsSchema = z.object({
	cost: z.number().nonnegative(),
	tokens: tokenCountsSchema,
	turns: z.number().int().nonnegative(),
	requests: z.number().int().nonnegative(),
	models: z.array(modelUsageStatsSchema),
});
export type UsageStats = z.output<typeof usageStatsSchema>;

export const contextStatsSchema = z.object({
	used: z.number().nonnegative(),
	window: z.number().nonnegative().nullable(),
	percent: z.number().nonnegative().nullable(),
});
export type ContextStats = z.output<typeof contextStatsSchema>;

export const lastStepSpeedSchema = z.object({
	tokensPerSecond: z.number().nonnegative(),
	generatedTokens: z.number().nonnegative(),
	elapsedMs: z.number().positive(),
	at: z.number(),
});
export type LastStepSpeed = z.output<typeof lastStepSpeedSchema>;

export const averageSpeedSchema = z.object({
	tokensPerSecond: z.number().nonnegative(),
	generatedTokens: z.number().nonnegative(),
	elapsedMs: z.number().positive(),
});
export type AverageSpeed = z.output<typeof averageSpeedSchema>;

export const speedStatsSchema = z.object({
	lastStep: lastStepSpeedSchema.nullable(),
	average: averageSpeedSchema.nullable(),
});
export type SpeedStats = z.output<typeof speedStatsSchema>;

export const compactionStatsSchema = z.object({
	total: z.number().int().nonnegative(),
	auto: z.number().int().nonnegative(),
	manual: z.number().int().nonnegative(),
	overflow: z.number().int().nonnegative(),
	active: z.boolean(),
	lastAt: z.number().nullable(),
});
export type CompactionStats = z.output<typeof compactionStatsSchema>;

export const toolCallByNameSchema = z.object({
	name: z.string(),
	count: z.number().int().nonnegative(),
	errors: z.number().int().nonnegative(),
});
export type ToolCallByName = z.output<typeof toolCallByNameSchema>;

export const toolCallStatsSchema = z.object({
	total: z.number().int().nonnegative(),
	running: z.number().int().nonnegative(),
	errors: z.number().int().nonnegative(),
	byTool: z.array(toolCallByNameSchema),
});
export type ToolCallStats = z.output<typeof toolCallStatsSchema>;

export const lastErrorSchema = z.object({
	message: z.string(),
	at: z.number(),
});
export type LastError = z.output<typeof lastErrorSchema>;

export const errorStatsSchema = z.object({
	failedRequests: z.number().int().nonnegative(),
	last: lastErrorSchema.nullable(),
});
export type ErrorStats = z.output<typeof errorStatsSchema>;

export const chatStatsModelSchema = z.object({
	providerID: z.string(),
	modelID: z.string(),
	variant: z.string().optional(),
});
export type ChatStatsModel = z.output<typeof chatStatsModelSchema>;

export const chatStatsStatusSchema = z.enum(["idle", "busy", "retry", "unknown"]);
export type ChatStatsStatus = z.output<typeof chatStatsStatusSchema>;

const chatStatsBaseSchema = z.object({
	chatId: z.string(),
	title: z.string().nullable(),
	directory: z.string().nullable(),
	workSessionId: z.string().nullable(),
	parentId: z.string().nullable(),
	status: chatStatsStatusSchema,
	agent: z.string().nullable(),
	model: chatStatsModelSchema.nullable(),
	startedAt: z.number().nullable(),
	lastActivityAt: z.number().nullable(),
	usage: usageStatsSchema,
	context: contextStatsSchema,
	speed: speedStatsSchema,
	compactions: compactionStatsSchema,
	toolCalls: toolCallStatsSchema,
	errors: errorStatsSchema,
	computedAt: z.number(),
});

export type ChatStats = z.output<typeof chatStatsBaseSchema> & {
	children?: ChatStats[] | undefined;
};

export const chatStatsSchema: z.ZodType<ChatStats, ChatStats> = chatStatsBaseSchema.extend({
	children: z.lazy(() => z.array(chatStatsSchema)).optional(),
});

export const statsTotalsSchema = z.object({
	usage: usageStatsSchema,
	speed: speedStatsSchema,
	compactions: compactionStatsSchema,
	toolCalls: toolCallStatsSchema,
	errors: errorStatsSchema,
});
export type StatsTotals = z.output<typeof statsTotalsSchema>;

export const workSessionStatsSchema = z.object({
	workSessionId: z.string(),
	chats: z.array(chatStatsSchema),
	totals: statsTotalsSchema,
	computedAt: z.number(),
});
export type WorkSessionStats = z.output<typeof workSessionStatsSchema>;

export const chatStatsInputSchema = z.object({
	chatId: z.string().min(1),
	includeSubagents: z.boolean().optional(),
});
export type ChatStatsInput = z.input<typeof chatStatsInputSchema>;

export const workSessionStatsInputSchema = z.object({
	workSessionId: z.string().min(1),
	includeSubagents: z.boolean().optional(),
});
export type WorkSessionStatsInput = z.input<typeof workSessionStatsInputSchema>;

/**
 * Read-only derived per-session and per-work-session statistics (usage,
 * context, speed, compactions, tool calls, errors). Contains aggregates,
 * names and statuses only — never prompt or transcript text, credentials,
 * or raw server handles.
 */
export const SessionInfo = defineDomainObject({
	id: "kilo.core/session-info",
	home: "main",
	description:
		"Derived per-session and per-work-session usage, context, speed, compaction, tool-call and error statistics.",
	state: z.object({}),
	methods: {
		chatStats: method(chatStatsInputSchema, chatStatsSchema),
		workSessionStats: method(workSessionStatsInputSchema, workSessionStatsSchema),
	},
	events: {
		updated: z.object({ chatId: z.string() }),
	},
});
