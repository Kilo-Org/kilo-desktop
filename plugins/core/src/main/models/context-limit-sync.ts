import type { KernelLogger } from "@kilo-desktop/kernel";

import { CUSTOM_MODEL_MAX_OUTPUT_SHARE, type CustomAiProviderApiFormat } from "../../contracts";
import {
	apiFormatOf,
	isCustomProviderPackage,
	limitEntry,
	reservedOutput,
	savedLimits,
} from "./custom-ai-provider";
import type { DerivedLimits } from "./derived-limits";
import type { KiloGlobalConfig, KiloModelsClient, KiloProviderList } from "./kilo-models-client";
import { readServerContextLimits, type ServerContextOptions } from "./server-context-limits";

/**
 * Keeps custom AI providers' context limits in Kilo's config equal to what
 * their servers run with, since a server can restart with another size.
 *
 * - It runs after each read of the AI providers, beside it: a slow server
 *   never delays the model list. Runs don't overlap; a read during a run
 *   starts one more after it.
 * - It follows a model whose limit is missing (Kilo never compacts those) or
 *   is still the one last detected. Any other limit was set by a person and
 *   is never changed. A server that tells nothing changes nothing.
 * - Changing Kilo's config stops the turns that are running, so a change waits
 *   until no chat is working, and is then worked out again from a new read.
 * - The config is read again right before writing, so an edit made while the
 *   servers were being asked wins. Only `limit` is written.
 * - The read after its own write starts no run, so a write that doesn't take
 *   effect can't loop.
 */
export interface ContextLimitSync {
	/** Compares the saved limits with the servers'; returns at once. */
	check(read: AiProvidersRead): void;
	/** Tells it the running chats finished, for a change that waited for them. */
	chatsIdle(): void;
	dispose(): void;
}

export interface AiProvidersRead {
	readonly client: KiloModelsClient;
	readonly list: KiloProviderList;
	readonly config: KiloGlobalConfig;
}

export interface ContextLimitSyncOptions extends ServerContextOptions {
	readonly derived: DerivedLimits;
	readonly logger: Pick<KernelLogger, "info" | "warn">;
	/** Whether another plugin or the account manages this provider. */
	readonly managedElsewhere: (aiProviderId: string) => boolean;
	readonly chatsWorking: () => boolean;
	/** Reads the AI providers again. */
	readonly reread: () => Promise<void>;
}

interface CustomProvider {
	readonly apiFormat: CustomAiProviderApiFormat;
	readonly baseUrl: string;
	readonly headers: Readonly<Record<string, string>>;
	/** Each model's limits; an unset one is absent, and so is an output Kilo reserved. */
	readonly models: ReadonlyMap<string, { readonly context?: number; readonly output?: number }>;
}

type LimitChanges = Readonly<Record<string, Readonly<Record<string, number>>>>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function customProvider(
	entry: unknown,
	reservedOutputOf: (modelId: string) => number | undefined,
): CustomProvider | undefined {
	if (!isRecord(entry) || !isCustomProviderPackage(entry.npm)) return undefined;
	const options = isRecord(entry.options) ? entry.options : {};
	if (typeof options.baseURL !== "string") return undefined;
	const headers = Object.entries(isRecord(options.headers) ? options.headers : {}).filter(
		(header): header is [string, string] => typeof header[1] === "string",
	);
	return {
		apiFormat: apiFormatOf(entry.npm),
		baseUrl: options.baseURL,
		headers: Object.fromEntries(headers),
		models: new Map(
			Object.entries(isRecord(entry.models) ? entry.models : {})
				.filter(([, model]) => isRecord(model))
				.map(([modelId, model]) => {
					const { output, ...limits } = savedLimits(model);
					const isTheirs = output !== undefined && output !== reservedOutputOf(modelId);
					return [modelId, isTheirs ? { ...limits, output } : limits];
				}),
		),
	};
}

export function createContextLimitSync(options: ContextLimitSyncOptions): ContextLimitSync {
	const { derived, logger } = options;
	let disposed = false;
	let running = false;
	let next: AiProvidersRead | undefined;
	let rereading = false;
	let waitingForChats = false;

	const readProvider = (aiProviderId: string, entry: unknown) =>
		customProvider(entry, (modelId) => derived.outputs.get(aiProviderId, modelId));

	const follows = (aiProviderId: string, modelId: string, context: number | undefined) =>
		context === undefined || context === derived.contexts.get(aiProviderId, modelId);

	/** The followed models of a provider whose server runs them with another context. */
	async function changesFor(
		aiProviderId: string,
		provider: CustomProvider,
		apiKey: string | undefined,
	): Promise<Readonly<Record<string, number>>> {
		const followed = [...provider.models].filter(([modelId, { context }]) =>
			follows(aiProviderId, modelId, context),
		);
		const found = await readServerContextLimits(
			{
				baseUrl: provider.baseUrl,
				apiFormat: provider.apiFormat,
				headers: provider.headers,
				apiKey,
				modelIds: followed.map(([modelId]) => modelId),
			},
			options,
		);
		return Object.fromEntries(
			Object.entries(found).filter(
				([modelId, context]) => context !== provider.models.get(modelId)?.context,
			),
		);
	}

	/** The found limits that still apply to the config as it is now. */
	function applicable(
		found: Readonly<Record<string, number>>,
		aiProviderId: string,
		before: CustomProvider,
		now: CustomProvider | undefined,
	): Readonly<Record<string, number>> {
		if (!now || now.baseUrl !== before.baseUrl) return {};
		return Object.fromEntries(
			Object.entries(found).filter(([modelId, context]) => {
				const saved = now.models.get(modelId);
				if (!saved || saved.context === context) return false;
				if (!follows(aiProviderId, modelId, saved.context)) return false;
				if (saved.output === undefined || saved.output <= context * CUSTOM_MODEL_MAX_OUTPUT_SHARE) {
					return true;
				}
				logger.warn(
					`Kept the context limit of ${aiProviderId}/${modelId}: its server's (${context}) leaves no room beside its max output (${saved.output})`,
				);
				return false;
			}),
		);
	}

	async function run({ client, list, config }: AiProvidersRead): Promise<void> {
		const providers = Object.entries(config.provider ?? {}).flatMap(([aiProviderId, entry]) => {
			const provider = options.managedElsewhere(aiProviderId)
				? undefined
				: readProvider(aiProviderId, entry);
			return provider ? [{ aiProviderId, provider }] : [];
		});
		const found = await Promise.all(
			providers.map(async ({ aiProviderId, provider }) => {
				const apiKey = list.all.find((entry) => entry.id === aiProviderId)?.key;
				return {
					aiProviderId,
					provider,
					limits: await changesFor(aiProviderId, provider, apiKey || undefined),
				};
			}),
		);
		const changed = found.filter(({ limits }) => Object.keys(limits).length > 0);
		if (changed.length === 0 || disposed) return;

		const latest = await client.readGlobalConfig();
		const changes: LimitChanges = Object.fromEntries(
			changed
				.map(({ aiProviderId, provider, limits }) => {
					const now = readProvider(aiProviderId, latest.provider?.[aiProviderId]);
					return [aiProviderId, applicable(limits, aiProviderId, provider, now)] as const;
				})
				.filter(([, limits]) => Object.keys(limits).length > 0),
		);
		if (Object.keys(changes).length === 0 || disposed) return;
		if (options.chatsWorking()) {
			waitingForChats = true;
			return;
		}
		await write(client, latest, changes);
	}

	async function write(
		client: KiloModelsClient,
		config: KiloGlobalConfig,
		changes: LimitChanges,
	): Promise<void> {
		const provider: Record<string, unknown> = {};
		const reserved: Record<string, Record<string, number>> = {};
		for (const [aiProviderId, limits] of Object.entries(changes)) {
			const saved = readProvider(aiProviderId, config.provider?.[aiProviderId]);
			const contexts = Object.entries(limits);
			const outputOf = (modelId: string) => saved?.models.get(modelId)?.output;
			provider[aiProviderId] = {
				models: Object.fromEntries(
					contexts.map(([modelId, context]) => [
						modelId,
						{ limit: limitEntry(context, outputOf(modelId)) },
					]),
				),
			};
			reserved[aiProviderId] = Object.fromEntries(
				contexts
					.filter(([modelId]) => outputOf(modelId) === undefined)
					.map(([modelId, context]) => [modelId, reservedOutput(context)]),
			);
		}
		await client.updateGlobalConfig({ provider });
		for (const [aiProviderId, limits] of Object.entries(changes)) {
			derived.contexts.record(aiProviderId, limits);
			derived.outputs.record(aiProviderId, reserved[aiProviderId] ?? {});
		}
		logger.info("Updated context limits from custom AI providers' servers", changes);
		rereading = true;
		try {
			await client.disposeInstances();
			await options.reread();
		} finally {
			rereading = false;
		}
	}

	async function runAll(first: AiProvidersRead): Promise<void> {
		running = true;
		next = first;
		try {
			while (next && !disposed) {
				const read = next;
				next = undefined;
				await run(read).catch((error: unknown) => {
					logger.warn("Could not update custom AI providers' context limits", error);
				});
			}
		} finally {
			running = false;
		}
	}

	return {
		check(read) {
			if (disposed || rereading) return;
			if (running) next = read;
			else void runAll(read);
		},
		chatsIdle() {
			if (!waitingForChats || disposed) return;
			waitingForChats = false;
			options.reread().catch((error: unknown) => {
				logger.warn("Could not read the AI providers", error);
			});
		},
		dispose() {
			disposed = true;
			next = undefined;
		},
	};
}
