import type { SessionMessageAssistant } from "@kilocode/client";

import type { SessionTree } from "../runtime/store/session-tree";
import type { Transcript } from "../runtime/store/types";

import type { KiloCatalogModel } from "../selection/model-catalog";
import type { CostLine } from "./cost-meter";

export type SessionModelUsageTokens = {
	input: number;
	output: number;
	reasoning: number;
	cache: { read: number; write: number };
};

export type SessionModelUsageTotals = {
	steps: number;
	cost: number;
	tokens: SessionModelUsageTokens;
};

export type SessionModelUsageModel = {
	providerID: string;
	modelID: string;
	steps: number;
	cost: number;
	tokens: SessionModelUsageTokens;
};

export type SessionModelUsage = {
	sessionIDs: readonly string[];
	totals: SessionModelUsageTotals;
	models: readonly SessionModelUsageModel[];
};

export type ComposerContextUsage = {
	used: number;
	total: number;
};

export type ComposerTokenUsage = {
	input: number;
	output: number;
	reasoning: number;
	cacheRead: number;
	cacheWrite: number;
};

export type ComposerUsageView = {
	tokensIn: number;
	tokensOut: number;
	cost: number;
	costLabel: string;
	tokensInLabel: string;
	tokensOutLabel: string;
	context: ComposerContextUsage;
	tokenUsage: ComposerTokenUsage;
	runCost: string;
	sessionCost: string;
	lines: readonly CostLine[];
};

const EMPTY_TOKENS: SessionModelUsageTokens = {
	input: 0,
	output: 0,
	reasoning: 0,
	cache: { read: 0, write: 0 },
};

const DATE_SUFFIX = /(?:-(?:20\d{6}|20\d{2}-\d{2}-\d{2}))(?:-v\d+(?::\d+)?)?$/i;

const usd = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
});

export function formatUsd(value: number): string {
	const amount = Math.max(0, Number.isFinite(value) ? value : 0);
	return usd.format(amount);
}

export function formatCompactCount(value: number): string {
	const count = Math.max(0, Number.isFinite(value) ? value : 0);
	if (count >= 999_950) return `${(count / 1_000_000).toFixed(1)}M`;
	if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
	return String(count);
}

export function lastAssistantCost(messages: Transcript): number | undefined {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.type !== "assistant") continue;
		const cost = asNonNegative(message.cost);
		if (cost > 0) return cost;
	}
	return undefined;
}

export function lastAssistantTokens(messages: Transcript): SessionModelUsageTokens | undefined {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.type !== "assistant" || !message.tokens) continue;
		const tokens = parseTokens(message.tokens);
		if (occupancyFromTokens(tokens) > 0) return tokens;
	}
	return undefined;
}

export function modelUsageName(
	model: Pick<SessionModelUsageModel, "providerID" | "modelID">,
	catalog: readonly KiloCatalogModel[] | undefined,
): string {
	const id = model.modelID.replace(DATE_SUFFIX, "");
	const match =
		catalog?.find(
			(entry) => entry.providerID === model.providerID && entry.modelID === model.modelID,
		) ?? catalog?.find((entry) => entry.providerID === model.providerID && entry.modelID === id);
	const name = match?.name ?? id;
	return name
		.replace(/^[^:]+:\s+/, "")
		.replace(/^[^/]+\//, "")
		.replace(/\s*\([^)]*%\s*off[^)]*\)\s*$/i, "")
		.replace(/^qwen(?=\d)/i, "Qwen ");
}

export function toCostLines(
	models: readonly SessionModelUsageModel[],
	totalCost: number,
	catalog: readonly KiloCatalogModel[] | undefined,
): CostLine[] {
	return models.map((model) => ({
		model: modelUsageName(model, catalog),
		inputTokens: model.tokens.input,
		outputTokens: model.tokens.output,
		cost: formatUsd(model.cost),
		share: totalCost > 0 ? model.cost / totalCost : 0,
	}));
}

export function toComposerUsageView(input: {
	usage: SessionModelUsage;
	tokens?: SessionModelUsageTokens;
	contextWindow: number | undefined;
	catalog: readonly KiloCatalogModel[] | undefined;
	runCost?: number | undefined;
}): ComposerUsageView {
	const billed = input.usage.totals.tokens;
	const sessionCost = input.usage.totals.cost;
	const runCost = input.runCost ?? sessionCost;
	const costLabel = formatUsd(sessionCost);
	const lines = toCostLines(input.usage.models, sessionCost, input.catalog);
	const tokens = input.tokens ?? EMPTY_TOKENS;
	return {
		tokensIn: billed.input,
		tokensOut: billed.output,
		cost: sessionCost,
		costLabel,
		tokensInLabel: formatCompactCount(billed.input),
		tokensOutLabel: formatCompactCount(billed.output),
		context: {
			used: occupancyFromTokens(tokens),
			total: input.contextWindow ?? 0,
		},
		tokenUsage: {
			input: billed.input,
			output: billed.output,
			reasoning: billed.reasoning,
			cacheRead: billed.cache.read,
			cacheWrite: billed.cache.write,
		},
		runCost: formatUsd(runCost),
		sessionCost: formatUsd(sessionCost),
		lines,
	};
}

const usageByTranscript = new WeakMap<object, readonly SessionModelUsageModel[]>();

/** One session's steps summed per model, kept per transcript array (a new one per change). */
function transcriptUsage(messages: Transcript): readonly SessionModelUsageModel[] {
	const cached = usageByTranscript.get(messages);
	if (cached) return cached;
	const byModel = new Map<string, SessionModelUsageModel>();
	for (const message of messages) {
		if (message.type !== "assistant") continue;
		const key = `${message.model.providerID}\n${message.model.id}`;
		const current = byModel.get(key) ?? {
			providerID: message.model.providerID,
			modelID: message.model.id,
			steps: 0,
			cost: 0,
			tokens: EMPTY_TOKENS,
		};
		byModel.set(key, addStep(current, message));
	}
	const models = [...byModel.values()];
	usageByTranscript.set(messages, models);
	return models;
}

function addStep(
	model: SessionModelUsageModel,
	step: SessionMessageAssistant,
): SessionModelUsageModel {
	return {
		...model,
		steps: model.steps + 1,
		cost: model.cost + asNonNegative(step.cost),
		tokens: step.tokens ? addTokens(model.tokens, parseTokens(step.tokens)) : model.tokens,
	};
}

function collectUsage(
	tree: SessionTree,
	sessionIDs: string[],
	byModel: Map<string, SessionModelUsageModel>,
): void {
	sessionIDs.push(tree.session.sessionId);
	for (const model of transcriptUsage(tree.session.messages)) {
		const key = `${model.providerID}\n${model.modelID}`;
		const current = byModel.get(key);
		byModel.set(
			key,
			current
				? {
						...current,
						steps: current.steps + model.steps,
						cost: current.cost + model.cost,
						tokens: addTokens(current.tokens, model.tokens),
					}
				: model,
		);
	}
	for (const child of tree.children) collectUsage(child, sessionIDs, byModel);
}

/**
 * What a session and its subagents' sessions spent, per model, from the
 * steps (assistant messages) their loaded transcripts hold: v2 has no
 * session model-usage call, and a step carries its model, cost and tokens.
 */
export function sessionModelUsageOf(tree: SessionTree): SessionModelUsage {
	const sessionIDs: string[] = [];
	const byModel = new Map<string, SessionModelUsageModel>();
	collectUsage(tree, sessionIDs, byModel);
	const models = [...byModel.values()];
	const totals = models.reduce<SessionModelUsageTotals>(
		(sum, model) => ({
			steps: sum.steps + model.steps,
			cost: sum.cost + model.cost,
			tokens: addTokens(sum.tokens, model.tokens),
		}),
		{ steps: 0, cost: 0, tokens: EMPTY_TOKENS },
	);
	return { sessionIDs, totals, models };
}

/** Last-step window fill: every token type, same as kilo `calcContextUsage`. */
function occupancyFromTokens(tokens: SessionModelUsageTokens): number {
	return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write;
}

function addTokens(
	left: SessionModelUsageTokens,
	right: SessionModelUsageTokens,
): SessionModelUsageTokens {
	return {
		input: left.input + right.input,
		output: left.output + right.output,
		reasoning: left.reasoning + right.reasoning,
		cache: {
			read: left.cache.read + right.cache.read,
			write: left.cache.write + right.cache.write,
		},
	};
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asFiniteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asNonNegative(value: unknown): number {
	const amount = asFiniteNumber(value);
	return amount !== undefined && amount > 0 ? amount : 0;
}

function parseTokens(value: unknown): SessionModelUsageTokens {
	const record = asRecord(value);
	const cache = asRecord(record?.cache);
	return {
		input: asNonNegative(record?.input),
		output: asNonNegative(record?.output),
		reasoning: asNonNegative(record?.reasoning),
		cache: {
			read: asNonNegative(cache?.read),
			write: asNonNegative(cache?.write),
		},
	};
}
