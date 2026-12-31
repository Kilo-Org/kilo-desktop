import {
	CUSTOM_AI_PROVIDER_API_FORMATS,
	CUSTOM_MODEL_LIMIT_RANGE,
	CUSTOM_MODEL_MAX_OUTPUT_SHARE,
	customAiProviderSchema,
	isWithinCustomModelLimitRange,
	KILO_AI_PROVIDER_ID,
	type CustomAiProvider,
	type CustomAiProviderApiFormat,
} from "@kilo-desktop/plugin-core/contracts";

/**
 * The custom AI provider form's model, its validation and its conversion to
 * and from `kilo.core/models`' `CustomAiProvider`. kilo.core validates again
 * and owns Kilo's config shape; this only catches what the person can fix
 * before saving.
 */

export const DEFAULT_API_FORMAT: CustomAiProviderApiFormat = "openai-compatible";

const API_FORMAT_LABELS: Readonly<Record<CustomAiProviderApiFormat, string>> = {
	"openai-compatible": "OpenAI Compatible",
	"openai-responses": "OpenAI Responses",
	"anthropic-messages": "Anthropic Messages",
};

export const API_FORMAT_ITEMS = CUSTOM_AI_PROVIDER_API_FORMATS.map((value) => ({
	value,
	label: API_FORMAT_LABELS[value],
}));

export interface HeaderRow {
	readonly rowID: string;
	readonly key: string;
	readonly value: string;
}

export interface ModelRow {
	readonly rowID: string;
	readonly id: string;
	readonly reasoning: boolean;
	readonly supportsImages: boolean;
	/** Kept from the saved model so an edit doesn't drop them; new models are named by their id. */
	readonly name?: string;
	readonly contextWindow?: number | undefined;
	readonly maxOutputTokens?: number | undefined;
	/** The context size last read from the server; `contextWindow` follows it while they're equal. */
	readonly detectedContextWindow?: number | undefined;
	/** Text in a limit's field that wasn't read yet, or can't be. */
	readonly typed?: { readonly [Field in LimitField]?: string | undefined } | undefined;
}

export interface CustomProviderFormState {
	readonly name: string;
	readonly apiFormat: CustomAiProviderApiFormat;
	readonly baseURL: string;
	readonly apiKey: string;
	readonly headers: readonly HeaderRow[];
	readonly models: readonly ModelRow[];
}

const INVALID_BASE_URL = "Base URL must start with http:// or https://";

/** The first value seen twice (trimmed, optionally case-insensitively), or undefined. */
export function findDuplicate(values: readonly string[], insensitive = false): string | undefined {
	const seen = new Set<string>();
	for (const value of values) {
		const key = insensitive ? value.trim().toLowerCase() : value.trim();
		if (!key) continue;
		if (seen.has(key)) return key;
		seen.add(key);
	}
	return undefined;
}

/** A stable id from the display name that no existing AI provider (or Kilo's gateway) uses. */
export function generateProviderID(name: string, blockedIds: readonly string[]): string {
	const normalized = name
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	const base = normalized || "custom-provider";
	const blocked = new Set([...blockedIds, KILO_AI_PROVIDER_ID]);
	if (!blocked.has(base)) return base;

	let suffix = 2;
	while (blocked.has(`${base}-${suffix}`)) suffix += 1;
	return `${base}-${suffix}`;
}

export function validateHeaders(headers: readonly HeaderRow[]): string | null {
	if (headers.some((row) => !row.key.trim() || !row.value.trim())) {
		return "Header name and value are both required";
	}
	const duplicate = findDuplicate(
		headers.map((row) => row.key),
		true,
	);
	return duplicate ? `Header "${duplicate}" is duplicated` : null;
}

export function emptyForm(): CustomProviderFormState {
	return {
		name: "",
		apiFormat: DEFAULT_API_FORMAT,
		baseURL: "",
		apiKey: "",
		headers: [],
		models: [],
	};
}

/** The form for editing a saved provider; its key field starts empty (blank keeps the stored key). */
export function formFromCustomAiProvider(provider: CustomAiProvider): CustomProviderFormState {
	return {
		name: provider.name,
		apiFormat: provider.apiFormat ?? DEFAULT_API_FORMAT,
		baseURL: provider.baseUrl,
		apiKey: "",
		headers: Object.entries(provider.headers ?? {}).map(([key, value]) => ({
			rowID: crypto.randomUUID(),
			key,
			value,
		})),
		models: provider.models.map((model) => ({
			rowID: crypto.randomUUID(),
			id: model.modelId,
			name: model.name,
			reasoning: model.reasoning === true,
			supportsImages: model.attachments === true,
			...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
			...(model.maxOutputTokens ? { maxOutputTokens: model.maxOutputTokens } : {}),
			...(model.detectedContextWindow
				? { detectedContextWindow: model.detectedContextWindow }
				: {}),
		})),
	};
}

/** The limits a person may type, matching `kilo.core`'s custom-provider range. */
const LIMIT_FIELDS = {
	contextWindow: { name: "Context", ...CUSTOM_MODEL_LIMIT_RANGE.contextWindow },
	maxOutputTokens: { name: "Max output", ...CUSTOM_MODEL_LIMIT_RANGE.maxOutputTokens },
} as const;
export type LimitField = keyof typeof LIMIT_FIELDS;
const LIMIT_FIELD_NAMES = Object.keys(LIMIT_FIELDS) as LimitField[];

/**
 * A typed token limit: a whole number, which may separate its thousands, or
 * thousands as context sizes are named (`64k` is 65,536). Undefined for an
 * empty field, which leaves the limit unset; null for anything else.
 */
export function parseTokenLimit(text: string, field: LimitField): number | undefined | null {
	if (!text.trim()) return undefined;
	const match = /^(\d+|\d{1,3}(?:[,_ ]\d{3})+)\s*(k?)$/i.exec(text.trim());
	if (!match) return null;
	const tokens = Number(match[1]!.replace(/\D/g, "")) * (match[2] ? 1_024 : 1);
	return isWithinCustomModelLimitRange(tokens, field) ? tokens : null;
}

export function withTypedLimit(model: ModelRow, field: LimitField, text: string): ModelRow {
	return { ...model, typed: { ...model.typed, [field]: text } };
}

/** The model with what was typed read into its limits; text that isn't a limit stays typed. */
export function readTypedLimits(model: ModelRow): ModelRow {
	let read = model;
	for (const field of LIMIT_FIELD_NAMES) {
		const text = read.typed?.[field];
		const limit = text === undefined ? null : parseTokenLimit(text, field);
		if (limit !== null) {
			read = { ...read, [field]: limit, typed: { ...read.typed, [field]: undefined } };
		}
	}
	return read;
}

/** What's wrong with the text in a limit's field, or null. A row without an id isn't saved, so nothing is. */
export function typedLimitError(model: ModelRow, field: LimitField): string | null {
	const id = model.id.trim();
	const text = model.typed?.[field];
	if (!id || text === undefined || parseTokenLimit(text, field) !== null) return null;
	const { name, min, max } = LIMIT_FIELDS[field];
	const range = `${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}`;
	return `${name} for "${modelLabel(id)}" must be a whole number from ${range}`;
}

export function hasTypedLimitError(model: ModelRow): boolean {
	return LIMIT_FIELD_NAMES.some((field) => typedLimitError(model, field) !== null);
}

/** What a limit's field shows. */
export function limitText(model: ModelRow, field: LimitField): string {
	return model.typed?.[field] ?? model[field]?.toString() ?? "";
}

/** The model with the context size its server told. */
export function withDetectedContext(model: ModelRow, detected: number): ModelRow {
	return {
		...model,
		contextWindow: detected,
		detectedContextWindow: detected,
		typed: { ...model.typed, contextWindow: undefined },
	};
}

/** Whether a model's context is unset or still what its server said. */
export function followsServerContext(model: ModelRow): boolean {
	if (!model.id.trim() || model.typed?.contextWindow !== undefined) return false;
	return !model.contextWindow || model.contextWindow === model.detectedContextWindow;
}

/** The id Kilo's own downloads end in (`<model>_<quantization>_<id>.gguf`). */
const DOWNLOAD_ID = /_[0-9a-f]{16}$/;
const SHARD = /-\d{5}-of-\d{5}$/;
const QUANTIZATION = /[-_.](i?q\d+(?:_[a-z0-9]+)*|bf16|f16|f32)$/i;

/**
 * A model id as shown. llama.cpp names a model started without an alias by
 * its file's path, shown as the model and its quantization: `gemma-3-4b-it
 * (Q4_K_M)`. Any other id is the server's own name and stays as it is.
 */
export function modelLabel(id: string): string {
	if (!/^(\/|[a-z]:\\)/i.test(id)) return id;
	const file = (id.split(/[\\/]/).at(-1) ?? "")
		.replace(/\.gguf$/i, "")
		.replace(SHARD, "")
		.replace(DOWNLOAD_ID, "");
	const label = file.replace(QUANTIZATION, (_, name: string) => ` (${name.toUpperCase()})`);
	return label.trim() || id;
}

/** What's wrong with a model's limits together: its max output must leave room for the conversation. */
export function tokenLimitError(model: ModelRow): string | null {
	const { contextWindow, maxOutputTokens } = model;
	if (!contextWindow || !maxOutputTokens) return null;
	if (maxOutputTokens <= contextWindow * CUSTOM_MODEL_MAX_OUTPUT_SHARE) return null;
	return `Max output for "${modelLabel(model.id.trim())}" must leave room for the conversation (at most half its context)`;
}

/**
 * Whether a model's context is still to be filled in. The form requires one:
 * Kilo reads a missing limit as 0, which turns its automatic compaction off,
 * so a long session runs until the server refuses the request.
 */
export function needsContext(model: ModelRow): boolean {
	return Boolean(model.id.trim()) && !limitText(model, "contextWindow").trim();
}

export function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

/** The origin of an http(s) URL, trimmed; undefined when it isn't one. */
export function urlOrigin(value: string): string | undefined {
	if (!isHttpUrl(value.trim())) return undefined;
	return new URL(value.trim()).origin;
}

/**
 * A form whose connection changed: contexts that were the old server's are
 * cleared (and the model needs a fresh detection or one typed in), manual
 * limits are kept, and no row still claims a context from the old server.
 */
export function withoutStaleDetectedContexts(
	form: CustomProviderFormState,
): CustomProviderFormState {
	return {
		...form,
		models: form.models.map((row) => {
			if (row.detectedContextWindow === undefined) return row;
			const followed = row.contextWindow === row.detectedContextWindow;
			return {
				...row,
				detectedContextWindow: undefined,
				...(followed
					? { contextWindow: undefined, typed: { ...row.typed, contextWindow: undefined } }
					: {}),
			};
		}),
	};
}

/** The filled-in header rows as the contract takes them; undefined when there are none. */
export function headerRecord(rows: readonly HeaderRow[]): Record<string, string> | undefined {
	const entries = rows
		.map((row) => [row.key.trim(), row.value.trim()] as const)
		.filter(([key, value]) => key && value);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** How to ask kilo.core about the form's server, as `kilo.core/models` takes it. */
export type ServerConnection = Pick<CustomAiProvider, "baseUrl" | "apiFormat" | "headers"> & {
	readonly apiKey?: string;
	readonly aiProviderId?: string;
};

/** `apiKey` as the contract reads it: undefined uses the saved provider's stored key. */
export function serverConnection(
	form: CustomProviderFormState,
	input: { readonly aiProviderId: string | undefined; readonly apiKey: string | undefined },
): ServerConnection {
	const headers = headerRecord(form.headers);
	return {
		baseUrl: form.baseURL.trim(),
		apiFormat: form.apiFormat,
		...(input.aiProviderId === undefined ? {} : { aiProviderId: input.aiProviderId }),
		...(input.apiKey === undefined ? {} : { apiKey: input.apiKey }),
		...(headers ? { headers } : {}),
	};
}

/**
 * The provider to save from a filled-in form, or what to fix first. `apiKey`
 * is passed through as the contract reads it: undefined keeps the stored key,
 * empty removes it.
 */
export function toCustomAiProvider(
	form: CustomProviderFormState,
	input: {
		readonly aiProviderId: string;
		readonly apiKey: string | undefined;
		readonly explicitHeaders?: boolean;
	},
): { value: CustomAiProvider } | { error: string } {
	const name = form.name.trim();
	if (!name) return { error: "Enter a provider name" };
	const baseUrl = form.baseURL.trim();
	if (!isHttpUrl(baseUrl)) return { error: INVALID_BASE_URL };
	const models = form.models.filter((model) => model.id.trim());
	if (models.length === 0) return { error: "At least one model is required" };
	const limitError = models.map(tokenLimitError).find((error) => error !== null);
	if (limitError) return { error: limitError };
	const headers = headerRecord(form.headers);
	const provider: CustomAiProvider = {
		aiProviderId: input.aiProviderId,
		name,
		baseUrl,
		apiFormat: form.apiFormat,
		...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
		...(headers ? { headers } : {}),
		...(headers && input.explicitHeaders ? { explicitHeaders: true } : {}),
		models: models.map((model) => ({
			modelId: model.id.trim(),
			name: model.name ?? modelLabel(model.id.trim()),
			reasoning: model.reasoning,
			attachments: model.supportsImages,
			...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
			...(model.maxOutputTokens ? { maxOutputTokens: model.maxOutputTokens } : {}),
			...(model.contextWindow && model.contextWindow === model.detectedContextWindow
				? { detectedContextWindow: model.detectedContextWindow }
				: {}),
		})),
	};
	const parsed = customAiProviderSchema.safeParse(provider);
	if (!parsed.success)
		return { error: parsed.error.issues[0]?.message ?? "Invalid custom AI provider" };
	return { value: provider };
}
