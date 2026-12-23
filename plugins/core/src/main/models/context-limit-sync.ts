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
 * - A context saved without an output gets one reserved, whoever set the
 *   context: Kilo would otherwise reserve 32,000 tokens (`reservedOutput`).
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
	readonly models: ReadonlyMap<string, SavedModel>;
}

interface SavedModel {
	readonly context?: number;
	/** A person's; absent when unset or reserved by Kilo. */
	readonly output?: number;
	/** Whether it has a context but no output at all. */
	readonly lacksOutput: boolean;
}

interface LimitChange {
	readonly context: number;
	/** Whether the context is the server's, not the one that was saved. */
	readonly detected: boolean;
	/** The person's max output; without one Kilo reserves it. */
	readonly output: number | undefined;
}

/** By AI provider id, then model id. */
type LimitChanges = ReadonlyMap<string, ReadonlyMap<string, LimitChange>>;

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
					const { context, output } = savedLimits(model);
					const isTheirs = output !== undefined && output !== reservedOutputOf(modelId);
					return [
						modelId,
						{
							...(context === undefined ? {} : { context }),
							...(isTheirs ? { output } : {}),
							lacksOutput: context !== undefined && output === undefined,
						},
					];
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

	/** What to change in the config as it is now, given the contexts found before. */
	function changesTo(
		aiProviderId: string,
		now: CustomProvider,
		found: ReadonlyMap<string, number>,
	): ReadonlyMap<string, LimitChange> {
		const changes = new Map<string, LimitChange>();
		for (const [modelId, saved] of now.models) {
			const { output } = saved;
			const context = found.get(modelId);
			if (context !== undefined && canTake(aiProviderId, modelId, saved, context)) {
				changes.set(modelId, { context, detected: true, output });
			} else if (saved.lacksOutput && saved.context !== undefined) {
				changes.set(modelId, { context: saved.context, detected: false, output });
			}
		}
		return changes;
	}

	function canTake(
		aiProviderId: string,
		modelId: string,
		saved: SavedModel,
		context: number,
	): boolean {
		if (saved.context === context || !follows(aiProviderId, modelId, saved.context)) return false;
		if (saved.output === undefined || saved.output <= context * CUSTOM_MODEL_MAX_OUTPUT_SHARE) {
			return true;
		}
		logger.warn(
			`Kept the context limit of ${aiProviderId}/${modelId}: its server's (${context}) leaves no room beside its max output (${saved.output})`,
		);
		return false;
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
		const mayChange = found.filter(
			({ provider, limits }) =>
				Object.keys(limits).length > 0 ||
				[...provider.models.values()].some((model) => model.lacksOutput),
		);
		if (mayChange.length === 0 || disposed) return;

		const latest = await client.readGlobalConfig();
		const changes: LimitChanges = new Map(
			mayChange.flatMap(({ aiProviderId, provider, limits }) => {
				const now = readProvider(aiProviderId, latest.provider?.[aiProviderId]);
				if (!now) return [];
				const isSameServer = now.baseUrl === provider.baseUrl;
				const contexts = new Map(isSameServer ? Object.entries(limits) : []);
				const models = changesTo(aiProviderId, now, contexts);
				return models.size > 0 ? [[aiProviderId, models] as const] : [];
			}),
		);
		if (changes.size === 0 || disposed) return;
		if (options.chatsWorking()) {
			waitingForChats = true;
			return;
		}
		await write(client, changes);
	}

	async function write(client: KiloModelsClient, changes: LimitChanges): Promise<void> {
		const provider = Object.fromEntries(
			[...changes].map(([aiProviderId, models]) => [
				aiProviderId,
				{
					models: Object.fromEntries(
						[...models].map(([modelId, { context, output }]) => [
							modelId,
							{ limit: limitEntry(context, output) },
						]),
					),
				},
			]),
		);
		await client.updateGlobalConfig({ provider });
		for (const [aiProviderId, models] of changes) {
			const detected = [...models].filter(([, change]) => change.detected);
			const reserved = [...models].filter(([, change]) => change.output === undefined);
			derived.contexts.record(
				aiProviderId,
				Object.fromEntries(detected.map(([modelId, { context }]) => [modelId, context])),
			);
			derived.outputs.record(
				aiProviderId,
				Object.fromEntries(
					reserved.map(([modelId, { context }]) => [modelId, reservedOutput(context)]),
				),
			);
		}
		logger.info("Updated the limits of custom AI providers' models", provider);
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
