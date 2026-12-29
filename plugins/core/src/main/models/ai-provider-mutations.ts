import type { z } from "zod";

import { KernelError } from "@kilo-desktop/kernel";

import type { AiProviderOAuthAuthorization, customAiProviderSchema } from "../../contracts";
import {
	fromKiloProviderEntry,
	isCustomProviderPackage,
	MASKED_API_KEY,
	resolveApiKeyChange,
	toKiloProviderEntry,
	withCustomProviderDeletions,
} from "./custom-ai-provider";
import type { KiloModelsClient } from "./kilo-models-client";

/**
 * Changes to AI providers in Kilo: keys go to Kilo's credential store
 * (`auth.set` / `auth.remove`), custom providers to the user's global config,
 * and every change ends by disposing the server's instances so they reload.
 * A failed credential change stops before the config is touched.
 */

type CustomAiProviderInput = z.output<typeof customAiProviderSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function trimRecord(
	record: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
	if (!record) return undefined;
	const entries = Object.entries(record)
		.map(([key, value]) => [key, value.trim()] as const)
		.filter(([, value]) => value.length > 0);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export async function connectAiProvider(
	client: KiloModelsClient,
	aiProviderId: string,
	apiKey: string,
	metadata?: Readonly<Record<string, string>>,
): Promise<void> {
	await client.setApiKey(aiProviderId, apiKey.trim(), trimRecord(metadata));
	await client.disposeInstances();
}

export async function authorizeAiProviderOAuth(
	client: KiloModelsClient,
	aiProviderId: string,
	method: number,
	inputs?: Readonly<Record<string, string>>,
): Promise<AiProviderOAuthAuthorization> {
	return client.authorizeAiProviderOAuth(aiProviderId, method, trimRecord(inputs));
}

export async function completeAiProviderOAuth(
	client: KiloModelsClient,
	aiProviderId: string,
	method: number,
	code?: string,
	signal?: AbortSignal,
): Promise<void> {
	const trimmedCode = code?.trim();
	await client.completeAiProviderOAuth(
		aiProviderId,
		method,
		trimmedCode ? trimmedCode : undefined,
		signal,
	);
}

/**
 * Removes the stored key, and the provider's config entry when it is a custom
 * one. `onWritten` is as for `saveCustomAiProvider`.
 */
export async function disconnectAiProvider(
	client: KiloModelsClient,
	aiProviderId: string,
	onWritten?: () => void,
): Promise<void> {
	const config = await client.readGlobalConfig();
	const entry = config.provider?.[aiProviderId];
	const custom = isRecord(entry) && isCustomProviderPackage(entry.npm);
	await client.removeApiKey(aiProviderId);
	if (custom) await client.updateGlobalConfig({ provider: { [aiProviderId]: null } });
	onWritten?.();
	await client.disposeInstances();
}

/**
 * `onWritten` runs as soon as the config is written, before Kilo reloads: what
 * is kept about the saved provider must match it even when reloading fails.
 */
export async function saveCustomAiProvider(
	client: KiloModelsClient,
	provider: CustomAiProviderInput,
	onWritten?: () => void,
): Promise<void> {
	const id = provider.aiProviderId;
	const config = await client.readGlobalConfig();
	const existing = config.provider?.[id];
	const entry = toKiloProviderEntry(provider, existing);
	if ("error" in entry) throw new KernelError("VALIDATION", entry.error);

	assertChangedOriginIsExplicit(
		existing,
		entry.value,
		provider.apiKey,
		provider.explicitHeaders === true,
	);

	const key = resolveApiKeyChange(provider.apiKey);
	if (key.mode === "set") await client.setApiKey(id, key.key);
	if (key.mode === "clear") await client.removeApiKey(id);
	await client.updateGlobalConfig({
		provider: { [id]: withCustomProviderDeletions(existing, entry.value) },
	});
	onWritten?.();
	await client.disposeInstances();
}

/** The custom provider as saved, its stored key masked; null when it isn't a custom provider. */
export async function readCustomAiProvider(
	client: KiloModelsClient,
	aiProviderId: string,
): Promise<CustomAiProviderInput | null> {
	const [config, list] = await Promise.all([client.readGlobalConfig(), client.listAiProviders()]);
	const hasStoredKey = Boolean(list.all.find((provider) => provider.id === aiProviderId)?.key);
	return fromKiloProviderEntry(aiProviderId, config.provider?.[aiProviderId], hasStoredKey);
}

interface CustomServerCredentials {
	readonly apiKey?: string | undefined;
	readonly headers?: Readonly<Record<string, string>> | undefined;
	/** Saved headers for the same origin whose `{env:}` may be filled in. */
	readonly savedHeaders?: Readonly<Record<string, string>> | undefined;
}

function savedHeadersFrom(saved: Record<string, unknown>): Record<string, string> | undefined {
	const entries = Object.entries(isRecord(saved.headers) ? saved.headers : {}).filter(
		(entry): entry is [string, string] => typeof entry[1] === "string",
	);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * The key and headers to ask a custom provider's server with: the ones given,
 * and the stored key when none is. What was saved for one server only goes to
 * that server, so a base URL being edited never receives another's secrets: a
 * header with a saved value is left out there, under whatever name.
 */
export async function customServerCredentials(
	client: KiloModelsClient,
	input: CustomServerCredentials & { readonly aiProviderId: string; readonly baseUrl: string },
): Promise<CustomServerCredentials> {
	const keepsKey = input.apiKey === undefined || input.apiKey === MASKED_API_KEY;
	const typedKey = keepsKey ? undefined : input.apiKey?.trim() || undefined;
	const config = await client.readGlobalConfig();
	const entry = config.provider?.[input.aiProviderId];
	const saved = isRecord(entry) && isRecord(entry.options) ? entry.options : {};

	if (!sameOrigin(saved.baseURL, input.baseUrl)) {
		const savedValues = new Set(
			Object.values(isRecord(saved.headers) ? saved.headers : {}).map((value) =>
				String(value).trim(),
			),
		);
		const typedHeaders = Object.entries(input.headers ?? {}).filter(
			([, value]) => !savedValues.has(value.trim()),
		);
		return { apiKey: typedKey, headers: Object.fromEntries(typedHeaders) };
	}
	const savedHeaders = savedHeadersFrom(saved);
	if (!keepsKey) return { apiKey: typedKey, headers: input.headers, savedHeaders };
	const list = await client.listAiProviders();
	const storedKey = list.all.find((provider) => provider.id === input.aiProviderId)?.key;
	return { apiKey: storedKey || undefined, headers: input.headers, savedHeaders };
}

function sameOrigin(savedUrl: unknown, url: string): boolean {
	if (typeof savedUrl !== "string" || !URL.canParse(savedUrl) || !URL.canParse(url)) return false;
	return new URL(savedUrl).origin === new URL(url).origin;
}

/**
 * A changed origin is a different server: its key and saved headers must be
 * given again or removed, so none saved for the old server is sent to the new
 * one without the person deciding.
 */
function assertChangedOriginIsExplicit(
	existing: unknown,
	next: {
		readonly options: { readonly baseURL: string; readonly headers?: Record<string, string> };
	},
	apiKey: string | undefined,
	explicitHeaders: boolean,
): void {
	const oldOptions =
		isRecord(existing) && isRecord(existing.options)
			? (existing.options as Record<string, unknown>)
			: {};
	if (oldOptions.baseURL === next.options.baseURL) return;
	if (
		!oldOptions.baseURL ||
		!URL.canParse(String(oldOptions.baseURL)) ||
		!URL.canParse(next.options.baseURL)
	)
		return;
	if (sameOrigin(oldOptions.baseURL, next.options.baseURL)) return;

	// Preserving a key can't be trusted on a changed origin: the stored key may
	// still exist even when `provider.list` omits the provider (Kilo couldn't
	// load it), so require an explicit set or clear rather than infer presence.
	if (resolveApiKeyChange(apiKey).mode === "preserve") {
		throw new KernelError(
			"VALIDATION",
			"The server's address changed. Enter the API key for the new server, or remove the stored key.",
		);
	}
	if (explicitHeaders) return;
	const oldHeaders = isRecord(oldOptions.headers) ? oldOptions.headers : {};
	const carried = Object.entries(next.options.headers ?? {})
		.filter(([name, value]) =>
			Object.entries(oldHeaders).some(
				([oldName, oldValue]) =>
					oldName.toLowerCase() === name.toLowerCase() && String(oldValue).trim() === value.trim(),
			),
		)
		.map(([name]) => name);
	if (carried.length > 0) {
		throw new KernelError(
			"VALIDATION",
			`The server's address changed. Re-enter or remove the saved headers: ${carried.join(", ")}.`,
		);
	}
}
