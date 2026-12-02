import { z } from "zod";

import { localModelSettingsSchema } from "../shared/settings/model-settings";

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
	managedFile: z.boolean().optional(),
	sizeBytes: z.number().int().positive().optional(),
});

export type LocalModel = z.infer<typeof localModelSchema>;
