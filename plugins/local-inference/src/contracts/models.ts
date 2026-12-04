import { z } from "zod";

import { localModelSettingsSchema } from "../shared/settings/model-settings";

export const modelLaunchSamplingSchema = z.object({
	temperature: z.number().min(0).max(2).optional(),
	topP: z.number().min(0).max(1).optional(),
	topK: z.number().int().min(0).max(100).optional(),
	minP: z.number().min(0).max(1).optional(),
	repeatPenalty: z.number().min(0).max(2).optional(),
	presencePenalty: z.number().min(0).max(2).optional(),
});

/**
 * How to run one installed model: llama.cpp flags for its preset section and
 * request sampling defaults. The person's own model settings always win.
 */
export const modelLaunchRecipeSchema = z.object({
	/** Shown with the model ("NVIDIA recipe · GeForce RTX · IQ4_XS"). */
	title: z.string().min(1),
	/** Preset flags (`spec-type = draft-mtp`); app-managed flags are dropped. */
	llamaFlags: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), z.string().min(1)).default({}),
	contextLength: z.number().int().min(256).max(1_048_576).optional(),
	sampling: modelLaunchSamplingSchema.optional(),
});
export type ModelLaunchRecipe = z.input<typeof modelLaunchRecipeSchema>;

export const localModelSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1).max(200),
	path: z.string().min(1).max(32_768),
	available: z.boolean(),
	addedAt: z.number().int().nonnegative(),
	settings: localModelSettingsSchema.optional(),
	catalog: z
		.object({
			modelId: z.string().min(1),
			quantizationId: z.string().min(1),
			publisher: z.string().min(1).max(200).optional(),
			/** The `model-catalog` contribution key; models added before catalogs were keyed have none. */
			source: z.string().min(1).optional(),
			/** Downloaded files besides `path` a launch recipe may point llama.cpp at (drafts, projectors). */
			files: z
				.array(
					z.object({
						role: z.enum(["shard", "draft", "mmproj"]),
						path: z.string().min(1).max(32_768),
					}),
				)
				.optional(),
		})
		.optional(),
	/** Active launch recipe applied when this model runs (derived from `launch-recipe` contributions; never persisted). */
	launchRecipe: modelLaunchRecipeSchema.optional(),
	managedFile: z.boolean().optional(),
	sizeBytes: z.number().int().positive().optional(),
});

export type LocalModel = z.infer<typeof localModelSchema>;
