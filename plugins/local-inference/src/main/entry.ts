/**
 * kilo.local-inference in main: the Local Model Server — GGUF models served by
 * one managed llama.cpp router behind an OpenAI-compatible proxy, offered to
 * Kilo as the `kilo-desktop-model-server` AI provider.
 *
 * Ownership and lifecycle:
 * - `LocalInferenceService` reconciles the registry (kv `models`, origin's),
 *   the router, the proxy and the provider entry, as in origin. Activation
 *   refreshes the registry and publishes the entry (the proxy listens, no
 *   process yet), so kilo.core's first config sync already has it.
 * - The router process belongs to the `router` kernel daemon
 *   (`window-shown`, its own restart): starting it lets the service run the
 *   router when models are registered; stopping it (quit, or a restart from
 *   Diagnostics) stops the router and the proxy. `prepare`, `connect` and the
 *   proxy's model loads ask `kernel/daemons` for it first, so a failed start
 *   shows in Diagnostics. llama.cpp comes from `LOCAL_LLAMA_SERVER_PATH`, else
 *   the `kilo.local-inference/llama-runtime` contributions (e.g.
 *   kilo.environments' conda environment), read per start.
 * - The provider entry and the router's API key (its env) are one
 *   `kilo.core/ai-provider` source; kilo.core writes the config and restarts
 *   the server, so nothing here re-registers when the router restarts.
 * - Origin's single domain object is split in three: `local-models`
 *   (installed models), `model-catalogs` (where new ones come from, and
 *   downloading them) and `model-server` (status and settings). One `sync`
 *   mirrors the services' state into all of them.
 * - Every implemented `kilo.local-inference/model-catalog` contribution is a
 *   catalog, keyed by its contribution key and followed live: a catalog's
 *   cached list is dropped whenever it calls back (its account changed), and
 *   `model-catalogs` shows each one's title and access, highest
 *   priority first. Catalog methods and downloads without a `source` use the
 *   first catalog. The catalog UI is behind the `local-model-catalog` flag (in
 *   the window).
 * - `kilo.local-inference/launch-recipe` contributions are asked, by
 *   priority, for each model's recipe whenever presets render; their flags
 *   and sampling sit under the person's model settings. A contribution
 *   calling back reconciles the router, which restarts only when a preset
 *   changed.
 * - The `settings.open` agent tool asks kilo.shell's `navigation` to open the
 *   section (a no-op without kilo.shell).
 * - Origin's saved registry and downloaded models are taken over once
 *   (`import-origin`); Anaconda Desktop's models are imported once by the
 *   `import` task.
 */
import path from "node:path";

import {
	definePlugin,
	KernelDaemon,
	KernelDaemons,
	KernelError,
	mainHost,
	type Contribution,
	type PluginEntry,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { AiProviderPoint, Tool } from "@kilo-desktop/plugin-core/contracts";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import {
	LlamaRuntime,
	LOCAL_AI_PROVIDER_ID,
	LOCAL_MODEL_SERVER_CONTRIBUTION,
	LOCAL_MODEL_SERVER_SETTINGS_SECTION,
	LocalModels,
	matchesDownloadIdentity,
	ModelCatalogPoint,
	ModelCatalogs,
	ModelLaunchRecipePoint,
	modelLaunchRecipeSchema,
	ModelServer,
	ROUTER_DAEMON_KEY,
	type LocalModel,
	type LocalModelsState,
	type ModelCatalog,
	type ModelCatalogAccess,
	type ModelCatalogSource,
	type ModelCatalogsState,
	type ModelCatalogSummary,
	type ModelLaunchRecipe,
	type ModelServerState,
} from "../contracts";
import { lacksToolCalling } from "../shared/catalog/tool-calling";
import { isAppManagedLlamaFlag, type LocalModelSettings } from "../shared/settings/model-settings";
import { ChatDownloadStore, type PersistedChatDownloads } from "./catalog/ChatDownloadStore";
import { ModelCatalogService, type CatalogSourceEntry } from "./catalog/ModelCatalogService";
import { ModelDownloadManager } from "./catalog/ModelDownloadManager";
import { importOriginLocalInference, type OriginLocalInferenceStore } from "./import-origin";
import { LocalInferenceService } from "./inference/LocalInferenceService";
import { importAnacondaDesktopModels } from "./integrations/anaconda-desktop";
import { requestContextLength } from "./integrations/kilo-provider-config";
import { createKiloProvider } from "./kilo-provider";
import { LocalModelRegistry } from "./models/LocalModelRegistry";
import { allocateLoopbackPort } from "./runtime/allocatePort";
import { LlamaRouterManager, type LlamaRouterManagerOptions } from "./runtime/LlamaRouterManager";
import { LocalChatProxy, type LocalChatProxyOptions } from "./runtime/LocalChatProxy";
import { resolveLlamaExecutable } from "./runtime/llamaRuntime";
import { createHardwareProfileReader, type HardwareProfileReader } from "./system/hardware-profile";
import {
	createLocalInferenceUsageCollector,
	type LocalInferenceUsageCollector,
} from "./system/resourceUsage";
import { localInferenceTools } from "./tools";

type Router = ConstructorParameters<typeof LocalInferenceService>[0]["router"];
type Proxy = ConstructorParameters<typeof LocalInferenceService>[0]["proxy"];

export interface LocalInferenceMainOptions {
	/** Origin's storage folder, whose registry and models are taken over once. */
	readonly originStorageDir?: (storageDir: string) => string;
	readonly createRouter?: (options: LlamaRouterManagerOptions) => Router;
	readonly createProxy?: (options: LocalChatProxyOptions) => Proxy;
	readonly hardwareProfile?: HardwareProfileReader;
	readonly usage?: () => LocalInferenceUsageCollector;
	readonly importAnacondaDesktopModels?: typeof importAnacondaDesktopModels;
	readonly networkInterfaces?: ConstructorParameters<
		typeof LocalInferenceService
	>[0]["networkInterfaces"];
	/** The clock for when models are added and catalogs were last read. */
	readonly now?: () => number;
}

/** How long a catalog's tool-calling answers count as current before a background read. */
const TOOL_CALLING_REFRESH_INTERVAL = 24 * 60 * 60 * 1000;

const SIGN_IN_UNAVAILABLE = "Sign-in is unavailable.";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const asKernelError = (error: unknown) =>
	error instanceof KernelError ? error : new KernelError("BUSINESS", errorMessage(error));

async function guarded<T>(operation: () => Promise<T> | T): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		throw asKernelError(error);
	}
}

type CatalogContribution = Contribution<typeof ModelCatalogPoint> & {
	readonly implementation: ModelCatalogSource;
};

const isImplemented = <T extends { readonly implementation?: unknown }>(
	contribution: T,
): contribution is T & { readonly implementation: NonNullable<T["implementation"]> } =>
	contribution.implementation !== undefined;

function accessOf(source: ModelCatalogSource): ModelCatalogAccess {
	try {
		return source.access();
	} catch (error) {
		return { status: "error", reason: errorMessage(error) };
	}
}

/**
 * Every implemented `model-catalog` contribution, highest priority first,
 * followed live: `onChange(key)` runs when one calls back, and `onChange()`
 * when the set of catalogs changes.
 */
function followCatalogs(sdk: PluginSdk, onChange: (key?: string) => void) {
	let catalogs: CatalogContribution[] = [];
	const stopFollowingSources = new Map<string, () => void>();
	const choose = () => {
		const next = sdk.extensions.list(ModelCatalogPoint).filter(isImplemented);
		const same =
			next.length === catalogs.length &&
			next.every(
				(contribution, index) =>
					contribution.key === catalogs[index]?.key &&
					contribution.implementation === catalogs[index]?.implementation,
			);
		if (same) return;
		for (const stop of stopFollowingSources.values()) stop();
		stopFollowingSources.clear();
		catalogs = next;
		for (const contribution of next) {
			const stop = contribution.implementation.subscribe?.(() => onChange(contribution.key));
			if (stop) stopFollowingSources.set(contribution.key, stop);
		}
		onChange();
	};
	choose();
	const stopFollowingPoint = sdk.extensions.subscribe(ModelCatalogPoint, choose);
	return {
		/** The catalog `key` names, or the first one without a key. */
		resolve: (key: string | undefined): CatalogSourceEntry | null => {
			const contribution =
				key === undefined ? catalogs[0] : catalogs.find((entry) => entry.key === key);
			return contribution ? { key: contribution.key, source: contribution.implementation } : null;
		},
		state: (): ModelCatalogSummary[] =>
			catalogs.map((contribution) => ({
				source: contribution.key,
				title: contribution.metadata.title,
				...(contribution.metadata.icon ? { icon: contribution.metadata.icon } : {}),
				access: accessOf(contribution.implementation),
			})),
		dispose: () => {
			stopFollowingPoint();
			for (const stop of stopFollowingSources.values()) stop();
		},
	};
}

/**
 * The `launch-recipe` contributions by priority, followed live: `onChange`
 * runs when they change or one calls back.
 */
function followLaunchRecipes(sdk: PluginSdk, onChange: () => void) {
	let stopFollowingSources: (() => void)[] = [];
	const follow = () => {
		for (const stop of stopFollowingSources) stop();
		stopFollowingSources = sdk.extensions
			.list(ModelLaunchRecipePoint)
			.filter(isImplemented)
			.flatMap((contribution) => {
				const stop = contribution.implementation.subscribe?.(onChange);
				return stop ? [stop] : [];
			});
	};
	follow();
	const stopFollowingPoint = sdk.extensions.subscribe(ModelLaunchRecipePoint, () => {
		follow();
		onChange();
	});
	return {
		recipeFor: (model: LocalModel): ModelLaunchRecipe | null => {
			for (const contribution of sdk.extensions.list(ModelLaunchRecipePoint)) {
				if (!contribution.implementation) continue;
				try {
					const recipe = contribution.implementation.recipeFor(model);
					if (!recipe) continue;
					const parsed = modelLaunchRecipeSchema.safeParse(recipe);
					if (parsed.success) return parsed.data;
					sdk.logger.warn(
						`Launch recipe "${contribution.key}" returned an invalid recipe for "${model.id}": ${parsed.error.message}`,
					);
				} catch (error) {
					sdk.logger.warn(
						`Launch recipe "${contribution.key}" failed for "${model.id}": ${errorMessage(error)}`,
					);
				}
			}
			return null;
		},
		dispose: () => {
			stopFollowingPoint();
			for (const stop of stopFollowingSources) stop();
		},
	};
}

/** The person's settings over the model's recipe sampling defaults. */
function withRecipeSampling(
	settings: LocalModelSettings | undefined,
	recipe: ModelLaunchRecipe | null,
): LocalModelSettings | undefined {
	if (!recipe?.sampling) return settings;
	return { ...recipe.sampling, ...settings };
}

function withoutCodingTools(settings: LocalModelSettings): LocalModelSettings {
	const { includeKiloContext: _dropped, ...rest } = settings;
	return rest;
}

/** llama.cpp from `LOCAL_LLAMA_SERVER_PATH`, else the `llama-runtime` contributions by priority. */
function resolveExecutable(sdk: PluginSdk): Promise<string> {
	const overridePath = process.env["LOCAL_LLAMA_SERVER_PATH"];
	return resolveLlamaExecutable({
		runtimes: sdk.extensions
			.list(LlamaRuntime)
			.filter(isImplemented)
			.map((contribution) => ({
				title: contribution.metadata.title,
				resolveExecutable: () => contribution.implementation.resolveExecutable(),
			})),
		logger: sdk.logger,
		...(overridePath ? { overridePath } : {}),
	});
}

export function createLocalInferenceMainEntry(
	options: LocalInferenceMainOptions = {},
): PluginEntry {
	let runImport: (() => Promise<void>) | undefined;
	let startRefreshing: (() => void) | undefined;
	let teardown: (() => Promise<void>) | undefined;

	return definePlugin({
		async register(sdk) {
			let activationStopped = false;
			let disposed = false;
			// Background catalog reads wait for start(), after imported models are in.
			let refreshStarted = false;
			runImport = undefined;
			startRefreshing = undefined;
			teardown = undefined;
			const host = mainHost(sdk);
			const storageDir = host.storage.dir;
			const modelsDir = path.join(storageDir, "models");
			const store = host.storage.kv<OriginLocalInferenceStore>({
				namespace: "models",
				defaults: { models: [] },
			});
			const originDir = options.originStorageDir?.(storageDir);
			if (originDir) {
				await importOriginLocalInference({ originDir, storageDir, store }).catch((error) =>
					sdk.logger.warn(
						`Could not import local models from ${originDir}; will try again next launch: ${errorMessage(error)}`,
					),
				);
			}
			const now = options.now ?? Date.now;
			const registry = new LocalModelRegistry(store, now);
			const chatDownloadsKv = host.storage.kv<PersistedChatDownloads>({
				namespace: "chat-downloads",
				defaults: { records: [] },
			});
			const chatDownloads = new ChatDownloadStore(chatDownloadsKv, now);

			let sync = () => {};
			const ensureRouter = async () => {
				// A failed start shows in Diagnostics; the caller still gets the service's own answer.
				await sdk.domainObjects
					.get(KernelDaemons)
					?.methods.ensureStarted({ key: ROUTER_DAEMON_KEY })
					.catch(() => undefined);
			};

			const launchRecipes = followLaunchRecipes(sdk, () => {
				sync();
				void service.reconcile().catch(() => undefined);
			});
			sdk.onDispose(() => launchRecipes.dispose());
			const routerOptions: LlamaRouterManagerOptions = {
				storageDir,
				launchRecipe: (model) => launchRecipes.recipeFor(model),
				resolveExecutable: () => resolveExecutable(sdk),
				allocatePort: allocateLoopbackPort,
				fetch: host.net.fetch,
				logger: sdk.logger,
				onStatusChange: () => sync(),
			};
			const router = (options.createRouter ?? ((o) => new LlamaRouterManager(o)))(routerOptions);
			const modelFor = (modelId: string) => registry.list().find((model) => model.id === modelId);
			const samplingFor = (modelId: string) => {
				const model = modelFor(modelId);
				return model
					? withRecipeSampling(model.settings, launchRecipes.recipeFor(model))
					: undefined;
			};
			const proxyOptions: LocalChatProxyOptions = {
				apiKey: router.apiKey,
				allocatePort: allocateLoopbackPort,
				fetch: host.net.fetch,
				logger: sdk.logger,
				prepareModel: async (modelId) => {
					await ensureRouter();
					await service.prepareModel(modelId);
				},
				getSamplingSettings: samplingFor,
				getIncludeKiloContext: (modelId) => {
					const model = modelFor(modelId);
					if (model && modelLacksToolCalling(model)) return false;
					return model?.settings?.includeKiloContext;
				},
				getContextLength: (modelId) => {
					const model = modelFor(modelId);
					if (!model) return undefined;
					return requestContextLength(
						withMaxContextLength(model),
						launchRecipes.recipeFor(model),
						service.serverSettings().llamaFlags ?? {},
					);
				},
			};
			const proxy = (options.createProxy ?? ((o) => new LocalChatProxy(o)))(proxyOptions);
			const provider = createKiloProvider(() => router.apiKey);
			const service = new LocalInferenceService({
				registry,
				managedModelsDir: modelsDir,
				...(originDir ? { originModelsDir: path.join(originDir, "models") } : {}),
				router,
				proxy,
				getKilo: () => provider.kilo,
				launchRecipe: (model) => launchRecipes.recipeFor(model),
				describeModel: (model) => withCodingToolsEnforced(withMaxContextLength(model)),
				emit: () => sync(),
				logger: sdk.logger,
				startHalted: true,
				...(options.networkInterfaces ? { networkInterfaces: options.networkInterfaces } : {}),
			});
			const usage = (options.usage ?? createLocalInferenceUsageCollector)();
			const hardware = options.hardwareProfile ?? createHardwareProfileReader();
			/** Installed models from the catalog `key` names (a ref without a source means the first). */
			const installedFrom = (key: string) =>
				registry
					.list()
					.filter(
						(model) => model.catalog && catalogSources.resolve(model.catalog.source)?.key === key,
					);
			/**
			 * Saves what a catalog read says about its installed models' tool
			 * calling: a stated answer or unknown replaces the saved one; a model
			 * the catalog no longer lists keeps its last answer. True when one changed.
			 */
			const saveToolCalling = (key: string, read: ModelCatalog): boolean => {
				const entriesById = new Map(read.models.map((entry) => [entry.id, entry]));
				const answers = new Map<string, boolean | undefined>();
				for (const model of installedFrom(key)) {
					const entry = entriesById.get(model.catalog!.modelId);
					if (entry) answers.set(model.id, entry.capabilities.toolCalling);
				}
				return registry.recordCatalogToolCalling(key, answers);
			};
			/**
			 * The maximum contexts in the last published models state (`sync`
			 * records it), so a read that restores ones an invalidation cleared
			 * still counts as a change.
			 */
			let publishedMaxContextLengths: string | undefined;
			/**
			 * Every catalog read (the settings page, the background refresh, a
			 * download's artifact lookup) can change what Kilo's `limit` and the
			 * router preset derive from it: a model's tool calling (see
			 * `withCodingToolsEnforced`) or an older download's maximum context
			 * (see `withMaxContextLength`). Only the newest read reaches here, so
			 * overlapping reads never republish a stale snapshot.
			 */
			const onCatalogRead = (key: string, read: ModelCatalog) => {
				const toolCallingChanged = saveToolCalling(key, read);
				const maximaChanged = maxContextLengths() !== publishedMaxContextLengths;
				if (!toolCallingChanged && !maximaChanged) return;
				sync();
				void service.reconcile().catch(() => undefined);
			};
			const catalog = new ModelCatalogService(
				(key) => catalogSources.resolve(key),
				() => hardware.read(),
				onCatalogRead,
			);
			const refreshing = new Set<string>();
			/**
			 * Reads a catalog in the background, when signed in and it has
			 * installed models, if it was never read or the last read is a day old.
			 * A model still without an answer after a read waits for the next one:
			 * some catalogs never state tool calling, and re-reading for them on
			 * every start or catalog change would defeat the daily bound.
			 */
			const refreshToolCalling = (key?: string) => {
				for (const summary of catalogSources.state()) {
					if (key !== undefined && summary.source !== key) continue;
					if (summary.access.status !== "signed-in" || refreshing.has(summary.source)) continue;
					const checkedAt = registry.catalogCheckedAt(summary.source);
					const stale =
						checkedAt === undefined || now() - checkedAt >= TOOL_CALLING_REFRESH_INTERVAL;
					if (!stale || installedFrom(summary.source).length === 0) continue;
					refreshing.add(summary.source);
					void catalog
						.list(summary.source)
						.catch((error) =>
							sdk.logger.warn(
								`Could not refresh local models' capabilities from ${summary.source}: ${errorMessage(error)}`,
							),
						)
						.finally(() => refreshing.delete(summary.source));
				}
			};
			const catalogSources = followCatalogs(sdk, (key) => {
				catalog.invalidate(key);
				sync();
				if (refreshStarted) refreshToolCalling(key);
			});
			sdk.onDispose(() => catalogSources.dispose());
			/** The catalog a request names, or the first; `key` is stable across catalog changes. */
			const catalogFor = (input: { source?: string | undefined } | undefined) =>
				catalogSources.resolve(input?.source);
			/**
			 * A catalog model that can't call tools never gets coding tools: its
			 * catalog's cached entry, else the answer saved on it.
			 */
			function modelLacksToolCalling(model: LocalModel): boolean {
				if (!model.catalog) return false;
				return lacksToolCalling(
					model,
					catalog.cachedModel(model.catalog.source, model.catalog.modelId),
				);
			}
			/**
			 * A model that can't call tools as the router and Kilo's provider entry
			 * see it: its prompt and tools replaced, as the proxy does.
			 */
			function withCodingToolsEnforced(model: LocalModel): LocalModel {
				if (!modelLacksToolCalling(model)) return model;
				return { ...model, settings: { ...model.settings, includeKiloContext: false } };
			}
			const withSource = <T extends { source?: string | undefined }>(input: T): T => {
				if (input.source !== undefined) return input;
				const first = catalogSources.resolve(undefined);
				return first ? { ...input, source: first.key } : input;
			};
			const downloads = new ModelDownloadManager({
				modelsDir,
				fetch: host.net.fetch,
				resolveArtifact: (identity) => catalog.resolveArtifact(identity),
				resolveDownloadUrl: (artifact, signal, file) => catalog.downloadUrl(artifact, signal, file),
				addModel: (input) => service.add(input),
				emit: () => sync(),
				logger: sdk.logger,
			});

			/**
			 * The catalog's maximum context: recorded at download, else the
			 * catalog's last snapshot (models downloaded before it was recorded).
			 */
			const withMaxContextLength = (model: LocalModel): LocalModel => {
				const maxContextLength =
					model.catalog?.contextWindowSize ??
					(model.catalog
						? catalog.cachedContextWindow(model.catalog.source, model.catalog.modelId)
						: undefined);
				return maxContextLength === undefined ? model : { ...model, maxContextLength };
			};
			const maxContextLengths = () =>
				registry
					.list()
					.map((model) => `${model.id}=${withMaxContextLength(model).maxContextLength ?? ""}`)
					.join("\n");
			const withLaunchRecipe = (registered: LocalModel): LocalModel => {
				const model = withMaxContextLength(registered);
				const recipe = launchRecipes.recipeFor(model);
				if (!recipe) return model;
				const llamaFlags = Object.fromEntries(
					Object.entries(recipe.llamaFlags ?? {}).filter(([key]) => !isAppManagedLlamaFlag(key)),
				);
				return {
					...model,
					launchRecipe: {
						...recipe,
						llamaFlags,
					},
				};
			};
			const listed = withLaunchRecipe;
			const listModelsWithRecipes = (): LocalModel[] => service.list().map(listed);
			const modelsSnapshot = (): LocalModelsState => ({ models: listModelsWithRecipes() });
			const catalogsSnapshot = (): ModelCatalogsState => {
				const currentDownloads = downloads.list();
				const catalogs = catalogSources.state();
				chatDownloads.syncDownloads(currentDownloads, catalogs[0]?.source);
				return {
					catalogs,
					downloads: currentDownloads,
					chatDownloads: [...chatDownloads.list()],
				};
			};
			const serverSnapshot = (): ModelServerState => ({ status: service.status });
			const models = sdk.domainObjects.provide(LocalModels, () => ({
				initialState: modelsSnapshot(),
				methods: {
					listModels: () => listModelsWithRecipes(),
					addModel: (input) => guarded(async () => listed(await service.add(input))),
					removeModel: async ({ id, mode }) => {
						const removed = await guarded(() => service.remove(id, mode));
						if (!removed) throw new KernelError("NOT_FOUND", "Local model not found.");
						return { ok: true as const };
					},
					updateModel: ({ id, settings }) =>
						guarded(async () => {
							try {
								const model = modelFor(id);
								const allowed =
									model && modelLacksToolCalling(model) ? withoutCodingTools(settings) : settings;
								return listed(await service.update(id, allowed));
							} catch (error) {
								if (errorMessage(error) === "Local model not found.") {
									throw new KernelError("NOT_FOUND", "Local model not found.");
								}
								throw error;
							}
						}),
				},
			}));
			const catalogs = sdk.domainObjects.provide(ModelCatalogs, () => ({
				initialState: catalogsSnapshot(),
				methods: {
					listCatalog: (input) => guarded(() => catalog.list(input?.source)),
					recommendedModels: (input) => guarded(() => catalog.recommend(input?.source)),
					resolveAccess: async (input) => {
						await guarded(() => catalogFor(input)?.source.resolveAccess?.());
					},
					signIn: async (input) => {
						const source = catalogFor(input)?.source;
						if (!source?.signIn) return { ok: false as const, reason: SIGN_IN_UNAVAILABLE };
						return guarded(() => source.signIn!());
					},
					cancelSignIn: async (input) => {
						await guarded(() => catalogFor(input)?.source.cancelSignIn?.());
					},
					listDownloads: () => downloads.list(),
					startDownload: (input) =>
						guarded(async () => {
							const resolved = withSource(input);
							const started = await downloads.start({
								...(resolved.source ? { source: resolved.source } : {}),
								modelId: resolved.modelId,
								quantizationId: resolved.quantizationId,
							});
							if (resolved.chatId) {
								const defaultSource = catalogSources.state()[0]?.source;
								chatDownloads.attach(
									{
										...(resolved.source ? { source: resolved.source } : {}),
										chatId: resolved.chatId,
										modelId: resolved.modelId,
										quantizationId: resolved.quantizationId,
										label: resolved.label ?? `${resolved.modelId} (${resolved.quantizationId})`,
										...(resolved.sourceTitle ? { sourceTitle: resolved.sourceTitle } : {}),
										...(resolved.sourceIcon ? { sourceIcon: resolved.sourceIcon } : {}),
										startedAt: resolved.startedAt ?? now(),
									},
									downloads.list(),
									defaultSource,
								);
								sync();
							}
							return started;
						}),
					attachDownloadToChat: (input) =>
						guarded(async () => {
							const resolved = withSource(input);
							const defaultSource = catalogSources.state()[0]?.source;
							const currentDownloads = downloads.list();
							if (
								!currentDownloads.some((download) =>
									matchesDownloadIdentity(resolved, download, defaultSource),
								)
							) {
								return { ok: true as const };
							}
							chatDownloads.attach(resolved, currentDownloads, defaultSource);
							sync();
							return { ok: true as const };
						}),
					cancelDownload: (input) => guarded(() => downloads.cancel(withSource(input))),
				},
			}));
			const server = sdk.domainObjects.provide(ModelServer, () => ({
				initialState: serverSnapshot(),
				methods: {
					status: () => service.status,
					prepare: async ({ modelId }) => {
						try {
							await ensureRouter();
							await service.prepareModel(modelId);
							return { ok: true as const };
						} catch (error) {
							sdk.logger.warn(`Could not prepare local model "${modelId}": ${errorMessage(error)}`);
							throw new KernelError("BUSINESS", "The local model could not be prepared.");
						}
					},
					connect: () =>
						guarded(async () => {
							await ensureRouter();
							await service.connect();
							return { ok: true as const };
						}),
					disconnect: () =>
						guarded(async () => {
							await service.disconnect();
							return { ok: true as const };
						}),
					retry: () => {
						service.retry();
						return { ok: true as const };
					},
					settings: () => service.serverSettings(),
					updateSettings: (input) => guarded(() => service.updateServerSettings(input)),
					usage: () => usage.read(),
					hardwareProfile: () => hardware.read(),
				},
			}));
			sync = () => {
				publishedMaxContextLengths = maxContextLengths();
				models.setState(modelsSnapshot());
				catalogs.setState(catalogsSnapshot());
				server.setState(serverSnapshot());
			};

			sdk.extensions.implement(AiProviderPoint, LOCAL_MODEL_SERVER_CONTRIBUTION, provider.source);
			sdk.extensions.implement(KernelDaemon, "router", {
				start: () => service.start(),
				stop: () => service.stop(),
			});
			const importModels = options.importAnacondaDesktopModels ?? importAnacondaDesktopModels;
			runImport = async () => {
				if (activationStopped || registry.isAnacondaDesktopModelsImported()) return;
				try {
					await importModels(
						(input) => (activationStopped ? Promise.resolve() : service.add(input)),
						sdk.logger,
					);
					if (!activationStopped) registry.setAnacondaDesktopModelsImported(true);
				} catch (error) {
					sdk.logger.error(`Failed to import Anaconda Desktop models: ${errorMessage(error)}`);
				}
			};
			startRefreshing = () => {
				if (activationStopped) return;
				refreshStarted = true;
				refreshToolCalling();
			};
			const tools = localInferenceTools({
				openSettings: async () => {
					await sdk.domainObjects
						.get(Navigation)
						?.methods.openSettings({ section: LOCAL_MODEL_SERVER_SETTINGS_SECTION });
				},
			});
			for (const [id, tool] of Object.entries(tools)) {
				sdk.extensions.implement(Tool, id, tool);
			}

			const disposeAll = async () => {
				if (disposed) return;
				disposed = true;
				activationStopped = true;
				usage.dispose();
				await downloads.dispose();
				service.dispose();
			};
			teardown = disposeAll;
			sdk.onDispose(() => {
				if (!disposed) void disposeAll();
			});

			try {
				await downloads.initialize();
				await registry.adoptLegacyManagedFiles(modelsDir);
			} catch (error) {
				sdk.logger.warn(`Could not prepare the local models folder: ${errorMessage(error)}`);
			}
			await service.initialize().catch((error) => {
				sdk.logger.error(`Local inference initialization failed: ${errorMessage(error)}`);
			});
			chatDownloads.reconcileOnBoot(service.list(), catalogSources.state()[0]?.source);
			sync();
			sdk.logger.info(`Local inference publishes the "${LOCAL_AI_PROVIDER_ID}" provider.`);
		},
		async start() {
			await runImport?.();
			startRefreshing?.();
		},
		async stop() {
			runImport = undefined;
			startRefreshing = undefined;
			const dispose = teardown;
			teardown = undefined;
			await dispose?.();
		},
	});
}
