import { describe, expect, it } from "vitest";

import type { ModelInfo, ModelsState } from "@kilo-desktop/plugin-core/contracts";

import { resolveAgentModel, searchAvailableModels } from "./models";

function modelInfo(
	overrides: Partial<ModelInfo> & Pick<ModelInfo, "aiProviderId" | "modelId" | "name">,
): ModelInfo {
	return {
		variants: [],
		attachments: true,
		reasoning: false,
		free: false,
		byok: false,
		...overrides,
	};
}

function catalog(patch: Partial<ModelsState> = {}): ModelsState {
	const entries = [
		modelInfo({
			aiProviderId: "kilo",
			modelId: "anthropic/claude-opus-4-6",
			name: "Claude Opus 4.6",
			variants: ["low", "medium", "high"],
			reasoning: true,
			recommendedIndex: 0,
		}),
		modelInfo({
			aiProviderId: "anthropic",
			modelId: "claude-opus-4-6",
			name: "Claude Opus 4.6",
			variants: ["low", "medium", "high"],
			reasoning: true,
			recommendedIndex: 1,
		}),
		modelInfo({
			aiProviderId: "anthropic",
			modelId: "claude-sonnet-4-5",
			name: "Claude Sonnet 4.5",
			variants: ["medium", "high"],
			reasoning: true,
			recommendedIndex: 2,
		}),
		modelInfo({
			aiProviderId: "openai",
			modelId: "gpt-5.4",
			name: "GPT-5.4",
			variants: ["low", "high"],
			reasoning: true,
			recommendedIndex: 1,
		}),
		modelInfo({
			aiProviderId: "kilo",
			modelId: "google/gemini-2.5-pro",
			name: "Gemini 2.5 Pro",
			variants: ["low", "high"],
			reasoning: true,
			recommendedIndex: 3,
		}),
		modelInfo({
			aiProviderId: "disconnected",
			modelId: "secret-model",
			name: "Disconnected Model",
			variants: [],
		}),
	];
	return {
		ready: true,
		followingAccount: false,
		aiProviders: {
			kilo: { id: "kilo", name: "Kilo Gateway", connected: true, env: [], canDisconnect: false },
			anthropic: {
				id: "anthropic",
				name: "Anthropic",
				connected: true,
				env: [],
				canDisconnect: true,
			},
			openai: { id: "openai", name: "OpenAI", connected: true, env: [], canDisconnect: true },
			disconnected: {
				id: "disconnected",
				name: "Disconnected",
				connected: false,
				env: [],
				canDisconnect: true,
			},
		},
		models: Object.fromEntries(
			entries.map((entry) => [`${entry.aiProviderId}/${entry.modelId}`, entry]),
		),
		defaults: { kilo: "anthropic/claude-opus-4-6", openai: "gpt-5.4" },
		preferences: {
			byAgent: {},
			variants: {},
			recent: [],
			favorites: [],
			autoFreeModels: true,
		},
		gatewayCatalog: { details: [], fetchedAt: null },
		...patch,
	};
}

describe("searchAvailableModels", () => {
	it("returns not-ready empty results while models are unavailable or switching accounts", () => {
		expect(searchAvailableModels(undefined, {})).toEqual({
			ready: false,
			models: [],
			total: 0,
			truncated: false,
		});
		expect(searchAvailableModels(catalog({ ready: false }), {})).toEqual({
			ready: false,
			models: [],
			total: 0,
			truncated: false,
		});
		expect(searchAvailableModels(catalog({ followingAccount: true }), {})).toEqual({
			ready: false,
			models: [],
			total: 0,
			truncated: false,
		});
	});

	it("excludes disconnected providers and supports lenient case/punctuation/order-independent queries", () => {
		const all = searchAvailableModels(catalog(), {});
		expect(all.ready).toBe(true);
		expect(all.models.map((entry) => entry.model)).not.toContain("disconnected/secret-model");

		const opus = searchAvailableModels(catalog(), { query: "opus claude" });
		expect(opus.models.map((entry) => entry.model)).toEqual([
			"kilo/anthropic/claude-opus-4-6",
			"anthropic/claude-opus-4-6",
		]);

		const gpt = searchAvailableModels(catalog(), { query: "gpt5.4" });
		expect(gpt.models[0]?.model).toBe("openai/gpt-5.4");
	});

	it("filters by provider id or display name and respects limit/truncated", () => {
		const filtered = searchAvailableModels(catalog(), { provider: "Kilo Gateway" });
		expect(filtered.models.every((entry) => entry.aiProviderId === "kilo")).toBe(true);

		const limited = searchAvailableModels(catalog(), { limit: 2 });
		expect(limited.models).toHaveLength(2);
		expect(limited.total).toBe(5);
		expect(limited.truncated).toBe(true);
	});
});

describe("resolveAgentModel", () => {
	it("falls back to user preferences when no model, provider, or variant is specified", () => {
		const state = catalog({
			preferences: {
				byAgent: { architect: { aiProviderId: "anthropic", modelId: "claude-sonnet-4-5" } },
				variants: { "architect/anthropic/claude-sonnet-4-5": "high" },
				recent: [],
				favorites: [],
				autoFreeModels: true,
			},
		});
		expect(resolveAgentModel(state, { agent: "architect" })).toEqual({
			aiProviderId: "anthropic",
			modelId: "claude-sonnet-4-5",
			name: "Claude Sonnet 4.5",
			variant: "high",
		});
	});

	it("matches exact qualified keys (including slash-containing gateway modelIds), modelIds, and fuzzy names", () => {
		const state = catalog();
		expect(
			resolveAgentModel(state, { model: "kilo/anthropic/claude-opus-4-6", variant: "HIGH" }),
		).toEqual({
			aiProviderId: "kilo",
			modelId: "anthropic/claude-opus-4-6",
			name: "Claude Opus 4.6",
			variant: "high",
		});

		expect(resolveAgentModel(state, { model: "google/gemini-2.5-pro" })).toEqual({
			aiProviderId: "kilo",
			modelId: "google/gemini-2.5-pro",
			name: "Gemini 2.5 Pro",
		});

		expect(resolveAgentModel(state, { model: "gpt5.4" })).toEqual({
			aiProviderId: "openai",
			modelId: "gpt-5.4",
			name: "GPT-5.4",
		});
	});

	it("prefers an explicit provider, then the user's preferred provider, then kilo gateway on ties", () => {
		const defaultKilo = catalog();
		expect(resolveAgentModel(defaultKilo, { model: "opus" })).toMatchObject({
			aiProviderId: "kilo",
			modelId: "anthropic/claude-opus-4-6",
		});

		expect(resolveAgentModel(defaultKilo, { model: "opus", provider: "anthropic" })).toMatchObject({
			aiProviderId: "anthropic",
			modelId: "claude-opus-4-6",
		});

		const prefersAnthropic = catalog({
			preferences: {
				byAgent: {},
				preferred: { aiProviderId: "anthropic", modelId: "claude-sonnet-4-5", variant: "high" },
				variants: {},
				recent: [],
				favorites: [],
				autoFreeModels: true,
			},
		});
		expect(resolveAgentModel(prefersAnthropic, { model: "opus" })).toMatchObject({
			aiProviderId: "anthropic",
			modelId: "claude-opus-4-6",
		});
	});

	it("applies a variant-only override to the user's preferred model and rejects unsupported variants", () => {
		const state = catalog({
			preferences: {
				byAgent: {},
				preferred: { aiProviderId: "openai", modelId: "gpt-5.4", variant: "low" },
				variants: {},
				recent: [],
				favorites: [],
				autoFreeModels: true,
			},
		});
		expect(resolveAgentModel(state, { variant: "high" })).toEqual({
			aiProviderId: "openai",
			modelId: "gpt-5.4",
			name: "GPT-5.4",
			variant: "high",
		});
		expect(() => resolveAgentModel(state, { model: "gpt-5.4", variant: "ultra" })).toThrow(
			/Available variants: low, high/i,
		);
	});

	it("throws a clear error with suggestions when the requested model or provider is unavailable", () => {
		const state = catalog();
		expect(() => resolveAgentModel(state, { model: "nonexistent-9000" })).toThrow(
			/No available model matched "nonexistent-9000"/i,
		);
		expect(() => resolveAgentModel(state, { model: "gpt-5.4", provider: "anthropic" })).toThrow(
			/provider "anthropic".*openai\/gpt-5\.4/i,
		);
		expect(() => resolveAgentModel(catalog({ ready: false }), { model: "opus" })).toThrow(
			/still loading/i,
		);
	});
});
