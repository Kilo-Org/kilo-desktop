import { z } from "zod";

import { defineDomainObject, defineEntity, method } from "@kilo-desktop/kernel";

const nothing = z.undefined();

/** One model of one AI provider, the shape every plugin passes around. */
export const modelRefSchema = z.object({
	aiProviderId: z.string().min(1),
	modelId: z.string().min(1),
});
export type ModelRef = z.output<typeof modelRefSchema>;

/** The `kilo.core/models` key of a model. */
export function modelKey(model: ModelRef): string {
	return `${model.aiProviderId}/${model.modelId}`;
}

/** One model an AI provider offers, resolved by `kilo.core/models`. */
export const Model = defineEntity({
	id: "kilo.core/model",
	description: "A model of an AI provider, keyed `<aiProviderId>/<modelId>`.",
});

export const modelFactSchema = z.object({
	label: z.string().min(1),
	value: z.string().min(1),
});
export type ModelFact = z.output<typeof modelFactSchema>;

export const modelSchema = modelRefSchema.extend({
	name: z.string(),
	/** Reasoning efforts it accepts, empty when it has none. */
	variants: z.array(z.string()),
	contextWindow: z.number().int().positive().optional(),
	maxOutputTokens: z.number().int().positive().optional(),
	/** Accepts images and files besides text. */
	attachments: z.boolean(),
	reasoning: z.boolean(),
	free: z.boolean(),
	/** Where the AI provider ranks it among its recommended models (lower first). */
	recommendedIndex: z.number().int().nonnegative().optional(),
	/** A line about it, from the AI provider. */
	description: z.string().optional(),
	/** Compact secondary line shown alongside the cost hint in model pickers. */
	subtitle: z.string().optional(),
	/** Provider-supplied key-value metadata shown in model detail popovers. */
	facts: z.array(modelFactSchema).optional(),
	/** USD per million input tokens, for model details. */
	inputPricePerMillion: z.number().nonnegative().optional(),
	/** USD per million output tokens, for a cost hint. */
	outputPricePerMillion: z.number().nonnegative().optional(),
	/** A Kilo Gateway model that can use one of the user's (or organisation's) own keys. */
	byok: z.boolean().default(false),
});
export type ModelInfo = z.output<typeof modelSchema>;

/** How many recently used models are remembered. */
export const RECENT_MODELS_LIMIT = 5;

export const modelPreferencesSchema = z.object({
	/** The model last picked for a new chat with each agent. */
	byAgent: z.record(z.string(), modelRefSchema),
	/** The model and effort last picked for a new chat with any agent; new chats start with it. */
	preferred: modelRefSchema.extend({ variant: z.string() }).optional(),
	/** Effort by `<agent>/<aiProviderId>/<modelId>`. */
	variants: z.record(z.string(), z.string()),
	recent: z.array(modelRefSchema).max(RECENT_MODELS_LIMIT),
	favorites: z.array(modelRefSchema),
	/** Opt-out for free (no-sign-in) models. */
	autoFreeModels: z.boolean(),
});
export type ModelPreferences = z.output<typeof modelPreferencesSchema>;

export const gatewayModelDetailsSchema = z.object({
	modelId: z.string().min(1),
	description: z.string().optional(),
	inputPricePerMillion: z.number().nonnegative().optional(),
	outputPricePerMillion: z.number().nonnegative().optional(),
	averageAttemptCostUsd: z.number().nonnegative().optional(),
	kiloBenchScore: z.number().min(0).max(1).optional(),
	codingIndex: z.number().nonnegative().optional(),
	codeModeRank: z.number().int().positive().optional(),
	enkryptRiskScore: z.number().min(0).max(100).optional(),
	contextWindow: z.number().int().positive().optional(),
	maxOutputTokens: z.number().int().positive().optional(),
	isFree: z.boolean().optional(),
	mayTrainOnYourPrompts: z.boolean().optional(),
	hasUserByokAvailable: z.boolean().optional(),
	modelPageSlug: z.string().min(1).optional(),
});
export type GatewayModelDetails = z.output<typeof gatewayModelDetailsSchema>;

export const modelsStateSchema = z.object({
	/** False until the models were read from the running server. */
	ready: z.boolean(),
	/**
	 * True from a change of signed-in account or organisation until the models
	 * are read for it: until then (including while that read keeps
	 * failing) the lists are the previous account's, and a model picked from
	 * them may not be offered.
	 */
	followingAccount: z.boolean(),
	/** Models of connected AI providers, by `<aiProviderId>/<modelId>`. */
	models: z.record(z.string(), modelSchema),
	/** Each connected AI provider's default model id (Kilo's organisation default for `kilo`). */
	defaults: z.record(z.string(), z.string()),
	/** The top-level `model` of the user's Kilo config, a default before any picker choice. */
	configuredModel: modelRefSchema.optional(),
	preferences: modelPreferencesSchema,
	/** Kilo's gateway catalog (prices, benchmarks, context sizes), by model id. */
	gatewayCatalog: z.object({
		details: z.array(gatewayModelDetailsSchema),
		/** Null until it has been read. */
		fetchedAt: z.number().nullable(),
	}),
});
export type ModelsState = z.output<typeof modelsStateSchema>;

/**
 * Every model the app can use and what the user prefers among them. Shared by
 * every window; read from the server together with `kilo.core/ai-providers`,
 * which is updated first, so a model's AI provider is there before it is.
 */
export const Models = defineDomainObject({
	id: "kilo.core/models",
	home: "main",
	description:
		"Available models, the preferred model, favourites, recent models and the gateway catalog.",
	state: modelsStateSchema,
	lookup: (state, key) => state.models[key],
	entity: Model,
	methods: {
		/** Reads the models and their AI providers again. */
		refresh: method(nothing, nothing),
		/** Reads the gateway catalog again when it is older than a few minutes. */
		refreshGatewayCatalog: method(nothing, nothing),
		/** A model (and effort) picked for a new chat with `agent`. */
		remember: method(
			z.object({ agent: z.string().min(1), model: modelRefSchema, variant: z.string().optional() }),
			nothing,
		),
		/** A model picked for an existing chat. */
		recordRecent: method(modelRefSchema, nothing),
		setFavorite: method(modelRefSchema.extend({ favorite: z.boolean() }), nothing),
		setAutoFreeModels: method(z.object({ enabled: z.boolean() }), nothing),
	},
});
