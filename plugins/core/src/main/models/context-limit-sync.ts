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
 * - Changing Kilo's config disposes all server instances inside `PATCH /global/config`
 *   before the write returns, stopping any running turns. Writes therefore wait
 *   until no chat is working and are then worked out again from a new read. A
 *   short race remains if a chat starts while the write is already in flight
 *   (the HTTP route does not expose a non-disposing update), so the write is
 *   treated as the reload and never followed by a second disposal.
 * - Writes go through the models' exclusive section: saves, connects and
 *   disconnects wait for the read and write to finish, and a change made while
 *   the servers were being asked makes this run give up for a fresh one.
 * - Only `limit` is written. The read after its own write starts no run, and
 *   after each write the effective config is read back to check whether another
 *   config file overrode a model's limit: a model that still shows a different
 *   limit is logged once and skipped for that provider, model and limit for the
 *   session, while unverified writes (when the read fails or omits the provider
 *   or model) are still recorded as derived so the sync keeps following them.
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
	/** Runs a config change with no other change or sync write in between. */
	readonly exclusive: <T>(task: () => Promise<T>) => Promise<T>;
	/** Changes after each save, connect or disconnect. */
	readonly revision: () => number;
	/** Reads the AI providers again; `skipCheck` for the read after its own write. */
	readonly reread: (skipCheck?: boolean) => Promise<void>;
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
	/** Whether its reserved output is missing or stale for a context a person changed. */
	readonly needsReserve: boolean;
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

function sameHeaders(
	a: Readonly<Record<string, string>>,
	b: Readonly<Record<string, string>>,
): boolean {
	const aKeys = Object.keys(a);
	return (
		aKeys.length === Object.keys(b).length &&
		aKeys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key])
	);
}

function sameServer(a: CustomProvider, b: CustomProvider): boolean {
	return (
		a.apiFormat === b.apiFormat && a.baseUrl === b.baseUrl && sameHeaders(a.headers, b.headers)
	);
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
					const automatic = output !== undefined && output === reservedOutputOf(modelId);
					const explicit = output !== undefined && !automatic ? output : undefined;
					return [
						modelId,
						{
							...(context === undefined ? {} : { context }),
							...(explicit === undefined ? {} : { output: explicit }),
							needsReserve:
								context !== undefined &&
								explicit === undefined &&
								output !== reservedOutput(context),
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
	/** A run found changes while chats were working, so a fresh checked read is owed once idle. */
	let pendingRecheck = false;
	/** Provider + model + written limit combinations whose write was overridden by another config file. */
	const skipped = new Set<string>();

	const skipKey = (
		aiProviderId: string,
		modelId: string,
		limit: { readonly context: number; readonly output: number },
	) => `${aiProviderId}\0${modelId}\0${limit.context}\0${limit.output}`;

	const isSkipped = (
		aiProviderId: string,
		modelId: string,
		context: number,
		output: number | undefined,
	) => skipped.has(skipKey(aiProviderId, modelId, limitEntry(context, output)!));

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
				savedHeaders: provider.headers,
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
			if (
				context !== undefined &&
				canTake(aiProviderId, modelId, saved, context) &&
				!isSkipped(aiProviderId, modelId, context, output)
			) {
				changes.set(modelId, { context, detected: true, output });
			} else if (
				saved.needsReserve &&
				saved.context !== undefined &&
				!isSkipped(aiProviderId, modelId, saved.context, output)
			) {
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
		const revision = options.revision();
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
			({ aiProviderId, provider, limits }) =>
				Object.entries(limits).some(
					([modelId, context]) =>
						!isSkipped(aiProviderId, modelId, context, provider.models.get(modelId)?.output),
				) ||
				[...provider.models].some(
					([modelId, model]) =>
						model.needsReserve &&
						model.context !== undefined &&
						!isSkipped(aiProviderId, modelId, model.context, model.output),
				),
		);
		if (mayChange.length === 0 || disposed) return;

		await options.exclusive(async () => {
			if (disposed || options.revision() !== revision) return;
			const latest = await client.readGlobalConfig();
			const changes: LimitChanges = new Map(
				mayChange.flatMap(({ aiProviderId, provider, limits }) => {
					const now = readProvider(aiProviderId, latest.provider?.[aiProviderId]);
					if (!now || !sameServer(now, provider)) return [];
					const models = changesTo(aiProviderId, now, new Map(Object.entries(limits)));
					return models.size > 0 ? [[aiProviderId, models] as const] : [];
				}),
			);
			if (changes.size === 0 || disposed) return;
			if (options.chatsWorking()) {
				pendingRecheck = true;
				return;
			}
			await write(client, changes);
		});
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
		const after = await client.readGlobalConfig().catch((error: unknown) => {
			logger.warn("Could not verify the limits written for custom AI providers", error);
			return undefined;
		});
		const appliedProvider: Record<
			string,
			{ models: Record<string, { limit: { context?: number; output?: number } }> }
		> = {};
		for (const [aiProviderId, models] of changes) {
			const entry = after?.provider?.[aiProviderId];
			const afterModels = isRecord(entry) && isRecord(entry.models) ? entry.models : undefined;
			const appliedDetected: [string, number][] = [];
			const appliedReserved: [string, number][] = [];
			const appliedModels: Record<string, { limit: { context?: number; output?: number } }> = {};
			for (const [modelId, change] of models) {
				const expected = limitEntry(change.context, change.output)!;
				const saved = afterModels?.[modelId];
				const effective = savedLimits(saved);
				const contextApplied = saved === undefined || effective.context === expected.context;
				const outputApplied = saved === undefined || effective.output === expected.output;
				if (contextApplied && change.detected) {
					appliedDetected.push([modelId, change.context]);
				}
				if (outputApplied && change.output === undefined) {
					appliedReserved.push([modelId, expected.output]);
				}
				if (contextApplied || outputApplied) {
					appliedModels[modelId] = {
						limit: {
							...(contextApplied ? { context: expected.context } : {}),
							...(outputApplied ? { output: expected.output } : {}),
						},
					};
				}
				if (contextApplied && outputApplied) continue;
				const key = skipKey(aiProviderId, modelId, expected);
				if (!skipped.has(key)) {
					skipped.add(key);
					logger.warn(
						`Skipped updating the limits of ${aiProviderId}/${modelId} to ${expected.context}/${expected.output}: another config file overrides it`,
					);
				}
			}
			if (appliedDetected.length > 0) {
				derived.contexts.record(aiProviderId, Object.fromEntries(appliedDetected));
			}
			if (appliedReserved.length > 0) {
				derived.outputs.record(aiProviderId, Object.fromEntries(appliedReserved));
			}
			if (Object.keys(appliedModels).length > 0) {
				appliedProvider[aiProviderId] = { models: appliedModels };
			}
		}
		if (Object.keys(appliedProvider).length > 0) {
			logger.info("Updated the limits of custom AI providers' models", appliedProvider);
		}
		await options.reread(true);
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
			if (disposed) return;
			if (running) next = read;
			else void runAll(read);
		},
		chatsIdle() {
			if (disposed || !pendingRecheck) return;
			void options
				.exclusive(async () => {
					if (disposed || options.chatsWorking() || !pendingRecheck) return;
					pendingRecheck = false;
					await options.reread();
				})
				.catch((error: unknown) => {
					logger.warn("Could not reload the AI providers after a limits change", error);
				});
		},
		dispose() {
			disposed = true;
			next = undefined;
		},
	};
}
