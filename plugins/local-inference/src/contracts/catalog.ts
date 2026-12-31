import { z } from "zod";

export const modelCatalogCapabilitiesSchema = z.object({
	chat: z.boolean(),
	embedding: z.boolean(),
	vision: z.boolean(),
	/**
	 * Whether the model can call tools. Omitted when the catalog does not know;
	 * an explicit `false` keeps an installed model's coding tools off.
	 */
	toolCalling: z.boolean().optional(),
});

export type ModelCatalogCapabilities = z.infer<typeof modelCatalogCapabilitiesSchema>;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i);

/** A GGUF file name kept as-is on disk (split shards must keep their `-0000N-of-0000M` names). */
const ggufFileNameSchema = z
	.string()
	.min(1)
	.max(255)
	.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.gguf$/);

export const modelCatalogFileRoleSchema = z.enum(["shard", "draft", "mmproj"]);
export type ModelCatalogFileRole = z.infer<typeof modelCatalogFileRoleSchema>;

/**
 * A file a quantization needs besides its main GGUF: the remaining shards of
 * a split model, a speculative-decoding draft model, or a vision projector.
 * Downloaded and verified with the main file, into the same folder.
 */
export const modelCatalogFileSchema = z.object({
	role: modelCatalogFileRoleSchema,
	name: ggufFileNameSchema,
	sizeBytes: z.number().int().positive(),
	sha256: sha256Schema,
});
export type ModelCatalogFile = z.infer<typeof modelCatalogFileSchema>;

export const modelCatalogQuantizationSchema = z.object({
	id: z.string().min(1),
	method: z.string().min(1),
	sizeBytes: z.number().int().positive(),
	sha256: sha256Schema,
	/** The main file's name; required to keep a split model's first shard findable. */
	fileName: ggufFileNameSchema.optional(),
	files: z.array(modelCatalogFileSchema).optional(),
});

export type ModelCatalogQuantization = z.infer<typeof modelCatalogQuantizationSchema>;

export const modelCatalogEntrySchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	description: z.string(),
	numParameters: z.number().int().nonnegative(),
	activeParameters: z.number().int().nonnegative().optional(),
	activeParametersEstimated: z.boolean().optional(),
	modelType: z.string(),
	publisher: z.string(),
	libraryName: z.string(),
	license: z.string(),
	contextWindowSize: z.number().int().nonnegative(),
	publishedAt: z.string().nullable().optional(),
	tags: z.array(z.string()).default([]),
	quantizations: z.array(modelCatalogQuantizationSchema).default([]),
	capabilities: modelCatalogCapabilitiesSchema.default({
		chat: false,
		embedding: false,
		vision: false,
	}),
});

export type ModelCatalogEntry = z.infer<typeof modelCatalogEntrySchema>;

export const modelCatalogSchema = z.object({
	models: z.array(modelCatalogEntrySchema),
	total: z.number().int().nonnegative(),
});

export type ModelCatalog = z.infer<typeof modelCatalogSchema>;

/** How well a model runs on this machine. */
export const modelFitSchema = z.enum(["runs-great", "runs-well", "tight-fit", "runs-slowly"]);

export type ModelFit = z.infer<typeof modelFitSchema>;

/** A catalog model picked for this machine, with the quantization to download. */
export const recommendedModelSchema = z.object({
	model: modelCatalogEntrySchema,
	quantizationId: z.string().min(1),
	/** How that quantization should run here ("Runs Great"). */
	fit: modelFitSchema,
	fitLabel: z.string().min(1),
	/** Estimated speed range here; null when it can't be estimated. */
	tokensPerSecond: z.object({ min: z.number().positive(), max: z.number().positive() }).nullable(),
});

export type RecommendedModel = z.infer<typeof recommendedModelSchema>;

/** The catalog's "Recommended Models" groups, best first; a group is empty when nothing fits. */
export const recommendedModelsSchema = z.object({
	coding: z.array(recommendedModelSchema),
	small: z.array(recommendedModelSchema),
});

export type RecommendedModels = z.infer<typeof recommendedModelsSchema>;

export const modelDownloadStatusSchema = z.enum([
	"downloading",
	"verifying",
	"cancelling",
	"completed",
	"failed",
	"cancelled",
]);

export const modelDownloadSchema = z.object({
	/** The `model-catalog` contribution key the model comes from; the first catalog when omitted. */
	source: z.string().min(1).optional(),
	modelId: z.string().min(1),
	quantizationId: z.string().min(1),
	/** What is being downloaded, so it can be shown without reading its catalog. */
	name: z.string().min(1).optional(),
	publisher: z.string().optional(),
	quantization: z.string().min(1).optional(),
	status: modelDownloadStatusSchema,
	transferredBytes: z.number().int().nonnegative(),
	totalBytes: z.number().int().positive(),
	percentage: z.number().int().min(0).max(100),
	/** Set when `status` is `"completed"`: the registered `LocalModel` id. */
	localModelId: z.string().min(1).optional(),
	error: z.string().min(1).optional(),
});

export type ModelDownload = z.infer<typeof modelDownloadSchema>;

export const modelDownloadIdentitySchema = modelDownloadSchema.pick({
	source: true,
	modelId: true,
	quantizationId: true,
});

export type ModelDownloadIdentity = z.infer<typeof modelDownloadIdentitySchema>;

export const chatDownloadRecordSchema = z.object({
	id: z.string().min(1),
	chatId: z.string().min(1),
	source: z.string().min(1).optional(),
	sourceTitle: z.string().min(1).optional(),
	sourceIcon: z.string().min(1).optional(),
	modelId: z.string().min(1),
	quantizationId: z.string().min(1),
	label: z.string().min(1),
	startedAt: z.number().int().nonnegative(),
	status: modelDownloadStatusSchema,
	percentage: z.number().int().min(0).max(100),
	transferredBytes: z.number().int().nonnegative(),
	totalBytes: z.number().int().positive().optional(),
	localModelId: z.string().min(1).optional(),
	error: z.string().min(1).optional(),
});
export type ChatDownloadRecord = z.infer<typeof chatDownloadRecordSchema>;

export const startDownloadInputSchema = modelDownloadIdentitySchema.extend({
	chatId: z.string().min(1).optional(),
	label: z.string().min(1).optional(),
	sourceTitle: z.string().min(1).optional(),
	sourceIcon: z.string().min(1).optional(),
	startedAt: z.number().int().nonnegative().optional(),
});
export type StartDownloadInput = z.infer<typeof startDownloadInputSchema>;

export const attachDownloadToChatInputSchema = modelDownloadIdentitySchema.extend({
	chatId: z.string().min(1),
	label: z.string().min(1),
	sourceTitle: z.string().min(1).optional(),
	sourceIcon: z.string().min(1).optional(),
	startedAt: z.number().int().nonnegative(),
});
export type AttachDownloadToChatInput = z.infer<typeof attachDownloadToChatInputSchema>;

/** Something a download identity can be matched against: a download, a record, an installed model's catalog. */
export interface DownloadIdentityMatch {
	readonly source?: string | undefined;
	readonly modelId?: string | undefined;
	readonly quantizationId?: string | undefined;
}

/**
 * True when `candidate` is the model `identity` names, treating a candidate
 * that names no source as the default catalog. Every place that pairs a
 * download with its record, chat card or installed model applies this rule.
 */
export function matchesDownloadIdentity(
	identity: DownloadIdentityMatch,
	candidate: DownloadIdentityMatch,
	defaultSource?: string,
): boolean {
	if (candidate.modelId !== identity.modelId) return false;
	if (candidate.quantizationId !== identity.quantizationId) return false;
	return (candidate.source ?? defaultSource) === (identity.source ?? defaultSource);
}

/** Every byte a quantization downloads: its main file and the files it needs. */
export function quantizationDownloadBytes(quantization: ModelCatalogQuantization): number {
	return (quantization.files ?? []).reduce(
		(total, file) => total + file.sizeBytes,
		quantization.sizeBytes,
	);
}
