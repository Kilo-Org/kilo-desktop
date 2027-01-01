import { describe, expect, it } from "vitest";

import { KILO_AI_PROVIDER_ID } from "@kilo-desktop/plugin-core/contracts";

import { preferredModelFor, resolveAgentModel, type ModelChoices } from "./agent-models";

function modelsState(patch: Partial<ModelChoices> = {}): ModelChoices {
	return {
		ready: true,
		followingAccount: false,
		aiProviders: {
			[KILO_AI_PROVIDER_ID]: {
				id: KILO_AI_PROVIDER_ID,
				name: "Kilo Gateway",
				connected: true,
				env: [],
				canDisconnect: false,
			},
			anthropic: {
				id: "anthropic",
				name: "Anthropic",
				connected: true,
				env: [],
				canDisconnect: true,
			},
			openai: {
				id: "openai",
				name: "OpenAI",
				connected: true,
				env: [],
				canDisconnect: true,
			},
			disconnected: {
				id: "disconnected",
				name: "Disconnected Provider",
				connected: false,
				env: [],
				canDisconnect: true,
			},
		},
		models: {
			"kilo/anthropic/claude-opus-4.6": {
				aiProviderId: KILO_AI_PROVIDER_ID,
				modelId: "anthropic/claude-opus-4.6",
				name: "Claude Opus 4.6",
				variants: ["low", "medium", "high"],
				attachments: true,
				reasoning: true,
				free: false,
				byok: false,
				recommendedIndex: 0,
			},
			"anthropic/claude-opus-4.6": {
				aiProviderId: "anthropic",
				modelId: "claude-opus-4.6",
				name: "Claude Opus 4.6",
				variants: ["low", "high"],
				attachments: true,
				reasoning: true,
				free: false,
				byok: false,
			},
			"openai/gpt-5": {
				aiProviderId: "openai",
				modelId: "gpt-5",
				name: "GPT-5",
				variants: ["low", "medium", "high"],
				attachments: true,
				reasoning: true,
				free: false,
				byok: false,
			},
			"openai/gpt-4o-mini": {
				aiProviderId: "openai",
				modelId: "gpt-4o-mini",
				name: "GPT-4o mini",
				variants: [],
				attachments: true,
				reasoning: false,
				free: false,
				byok: false,
			},
			"disconnected/secret-model": {
				aiProviderId: "disconnected",
				modelId: "secret-model",
				name: "Secret Model",
				variants: ["high"],
				attachments: true,
				reasoning: true,
				free: false,
				byok: false,
			},
		},
		defaults: {
			openai: "gpt-5",
		},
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

describe("agent-models resolution", () => {
	it("resolves informal queries (spacing, punctuation, order-independent tokens) and prefers Kilo when tied", () => {
		const state = modelsState();

		expect(resolveAgentModel(state, { model: "opus 4.6" })).toEqual({
			aiProviderId: KILO_AI_PROVIDER_ID,
			modelId: "anthropic/claude-opus-4.6",
			name: "Claude Opus 4.6",
		});
		expect(resolveAgentModel(state, { model: "4.6 opus claude" })).toEqual({
			aiProviderId: KILO_AI_PROVIDER_ID,
			modelId: "anthropic/claude-opus-4.6",
			name: "Claude Opus 4.6",
		});
		expect(resolveAgentModel(state, { model: "gpt5" })).toEqual({
			aiProviderId: "openai",
			modelId: "gpt-5",
			name: "GPT-5",
		});
	});

	it("disambiguates by provider ID or display name and validates reasoning variants", () => {
		const state = modelsState();

		expect(
			resolveAgentModel(state, { model: "opus", provider: "Anthropic", variant: "HIGH" }),
		).toEqual({
			aiProviderId: "anthropic",
			modelId: "claude-opus-4.6",
			name: "Claude Opus 4.6",
			variant: "high",
		});

		expect(() =>
			resolveAgentModel(state, { model: "opus", provider: "anthropic", variant: "max" }),
		).toThrow(/Available variants: low, high/i);

		expect(() => resolveAgentModel(state, { model: "gpt-4o-mini", variant: "high" })).toThrow(
			/does not support reasoning effort variants/i,
		);
	});

	it("supports provider-only and variant-only requests", () => {
		const state = modelsState({
			configuredModel: { aiProviderId: "openai", modelId: "gpt-5" },
		});

		expect(resolveAgentModel(state, { provider: "openai" })).toEqual({
			aiProviderId: "openai",
			modelId: "gpt-5",
			name: "GPT-5",
		});
		expect(resolveAgentModel(state, { variant: "medium" })).toEqual({
			aiProviderId: "openai",
			modelId: "gpt-5",
			name: "GPT-5",
			variant: "medium",
		});
	});

	it("matches usePersistedModelSelection preference order (preferred before byAgent), falls through disconnected models, and normalizes empty variants", () => {
		const state = modelsState({
			preferences: {
				preferred: {
					aiProviderId: KILO_AI_PROVIDER_ID,
					modelId: "anthropic/claude-opus-4.6",
					variant: "high",
				},
				byAgent: {
					architect: { aiProviderId: "openai", modelId: "gpt-5" },
				},
				variants: {
					"architect/kilo/anthropic/claude-opus-4.6": "",
				},
				recent: [],
				favorites: [],
				autoFreeModels: true,
			},
		});

		expect(preferredModelFor(state, "architect")).toEqual({
			aiProviderId: KILO_AI_PROVIDER_ID,
			modelId: "anthropic/claude-opus-4.6",
			name: "Claude Opus 4.6",
			variant: "high",
		});

		const preferredOverridesAgentVariant = modelsState({
			preferences: {
				preferred: {
					aiProviderId: KILO_AI_PROVIDER_ID,
					modelId: "anthropic/claude-opus-4.6",
					variant: "medium",
				},
				byAgent: {},
				variants: {
					"architect/kilo/anthropic/claude-opus-4.6": "low",
				},
				recent: [],
				favorites: [],
				autoFreeModels: true,
			},
		});
		expect(preferredModelFor(preferredOverridesAgentVariant, "architect")).toEqual({
			aiProviderId: KILO_AI_PROVIDER_ID,
			modelId: "anthropic/claude-opus-4.6",
			name: "Claude Opus 4.6",
			variant: "medium",
		});

		const preferredEmptyClearsAgentVariant = modelsState({
			preferences: {
				preferred: {
					aiProviderId: KILO_AI_PROVIDER_ID,
					modelId: "anthropic/claude-opus-4.6",
					variant: "",
				},
				byAgent: {},
				variants: {
					"architect/kilo/anthropic/claude-opus-4.6": "low",
				},
				recent: [],
				favorites: [],
				autoFreeModels: true,
			},
		});
		expect(preferredModelFor(preferredEmptyClearsAgentVariant, "architect")).toEqual({
			aiProviderId: KILO_AI_PROVIDER_ID,
			modelId: "anthropic/claude-opus-4.6",
			name: "Claude Opus 4.6",
		});

		const disconnectedPreferred = modelsState({
			preferences: {
				preferred: { aiProviderId: "disconnected", modelId: "secret-model", variant: "high" },
				byAgent: { architect: { aiProviderId: "openai", modelId: "gpt-5" } },
				variants: { "architect/openai/gpt-5": "low" },
				recent: [],
				favorites: [],
				autoFreeModels: true,
			},
		});

		expect(preferredModelFor(disconnectedPreferred, "architect")).toEqual({
			aiProviderId: "openai",
			modelId: "gpt-5",
			name: "GPT-5",
			variant: "low",
		});
	});

	it("skips disconnected models and reports helpful alternatives when no match is found", () => {
		const state = modelsState();

		expect(() => resolveAgentModel(state, { model: "secret-model" })).toThrow(
			/Available examples:/i,
		);
		expect(() => resolveAgentModel(state, { model: "gpt-5", provider: "anthropic" })).toThrow(
			/Matching models on other providers: openai\/gpt-5/i,
		);
		expect(() => resolveAgentModel(state, { provider: "disconnected" })).toThrow(
			/Connected providers:/i,
		);
		expect(() => resolveAgentModel(undefined, { model: "opus" })).toThrow(/still loading/i);
	});
});
