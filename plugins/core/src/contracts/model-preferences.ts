import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

import { modelRefSchema } from "./models";

const nothing = z.undefined();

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
export type ModelPreferencesState = z.output<typeof modelPreferencesSchema>;

/**
 * Which models the person likes to use: what new chats start with, their
 * favourites and the ones used lately. Saved on this device and shared by
 * every window. A preferred model may no longer be offered; see
 * `kilo.core/models` for those that are.
 */
export const ModelPreferences = defineDomainObject({
	id: "kilo.core/model-preferences",
	home: "main",
	description: "Which models the person likes to use: preferred, favourite and recent ones.",
	state: modelPreferencesSchema,
	methods: {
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
