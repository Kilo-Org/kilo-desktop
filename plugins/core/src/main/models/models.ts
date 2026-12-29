import {
	KERNEL_OWNER,
	KernelError,
	mainHost,
	type DomainObjectCaller,
	type DomainObjectContext,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import {
	AiProviderPoint,
	Chats,
	CORE_PLUGIN_ID,
	KILO_AI_PROVIDER_ID,
	KiloAccount,
	KiloServer,
	Models,
	ServerEnv,
	type AccountState,
	type CustomAiProvider,
	type ModelsState,
} from "../../contracts";
import { mapAiProviderList } from "./ai-provider-list";
import {
	authorizeAiProviderOAuth,
	completeAiProviderOAuth,
	connectAiProvider,
	customServerCredentials,
	disconnectAiProvider,
	readCustomAiProvider,
	saveCustomAiProvider,
} from "./ai-provider-mutations";
import { createContextLimitSync } from "./context-limit-sync";
import { MASKED_API_KEY, reservedOutput } from "./custom-ai-provider";
import { openDerivedLimits } from "./derived-limits";
import { fetchGatewayModelDetails, GATEWAY_CATALOG_FRESH_MS } from "./gateway-catalog";
import type { CreateKiloModelsClient, KiloModelsClient } from "./kilo-models-client";
import { openModelPreferences, type SavedPreferenceSources } from "./preferences";
import { presentEnvNames } from "./present-env";
import { sanitizeContributedEnv, scrubInheritedServerEnv } from "../server-env-policy";
import { readServerContextLimits } from "./server-context-limits";
import { listServerModels } from "./server-models";

/**
 * The `kilo.core/models` domain object: every model the app can use, with
 * its AI provider, and the user's choices among them.
 *
 * AI providers and models are read from the running Kilo server
 * (`provider.list` and the user's global config), through kilo.core's own
 * `kilo.core/server` connection. Reads happen when the server becomes ready,
 * on `refresh()`, after this area's own mutations, when the signed-in
 * account or its organisation changes (`kilo.core/account`, optional) and
 * when `kilo.core/ai-provider` contributions change. Reads never overlap:
 * a trigger during a read runs one more read after it, so the last state
 * always reflects the latest trigger. Automatic reads only use a server
 * that is already ready; `refresh()` and mutations start it. A list with no
 * AI providers at all means Kilo is still loading them, so it is read again
 * a few times before it is believed. A failed read keeps the last state.
 *
 * An account change sets `followingAccount` inside the account's own update
 * (state listeners run before the change is sent to windows, so every window
 * sees it first), and only a read that started after the latest change and
 * landed clears it; a failed read leaves the previous account's lists, so it
 * stays set. Chat waits on it so a turn isn't sent with a model only the
 * previous account was offered.
 *
 * Mutations hand credentials to Kilo, so they (and `customAiProvider`,
 * `presentEnv`) are refused to every caller but kilo.core, kilo.shell and
 * the main kernel. Kilo's gateway and plugin-contributed AI providers are
 * managed elsewhere (the account, the contributing plugin) and refused too.
 *
 * A custom AI provider's context limits can come from its server: the form
 * asks for them (`detectCustomModelContext`), and after every read
 * `context-limit-sync.ts` brings the saved ones up to date. Which limits came
 * from a server, and which outputs Kilo reserved, is kept in kv
 * (`derived-limits.ts`), so one a person typed is never replaced.
 *
 * Preferences live in kilo.core's kv (see `preferences.ts`); the gateway
 * catalog is public presentation data, read on demand and shared by every
 * window, with concurrent refreshes sharing one read.
 */

export interface ModelsOptions {
	/** A client for the running Kilo server's model API. */
	readonly createClient: CreateKiloModelsClient;
	/** Reads Kilo's public gateway catalog, and custom AI providers' servers. */
	readonly fetch: typeof globalThis.fetch;
	/** The predecessors' saved preferences, adopted once. */
	readonly savedPreferences?: SavedPreferenceSources;
	/** The environment `presentEnv` checks and custom providers' headers refer to. */
	readonly env?: NodeJS.ProcessEnv;
	readonly now?: () => number;
	/** Wait before reading an empty AI provider list again. */
	readonly emptyListRetryMs?: number;
}

/** The plugins besides kilo.core that may change AI provider credentials. */
const CREDENTIAL_CALLERS: ReadonlySet<string> = new Set([CORE_PLUGIN_ID, "kilo.shell"]);

const EMPTY_LIST_RETRIES = 5;

function stringEnv(value: unknown): Record<string, string> | undefined {
	if (!value || typeof value !== "object") return undefined;
	const entries: [string, string][] = [];
	for (const [name, item] of Object.entries(value)) {
		if (typeof item === "string") entries.push([name, item]);
	}
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function assertCredentialCaller(caller: DomainObjectCaller): void {
	if (CREDENTIAL_CALLERS.has(caller.pluginId)) return;
	if (caller.pluginId === KERNEL_OWNER && caller.process === "main") return;
	throw new KernelError(
		"PERMISSION_DENIED",
		"Only kilo.core and kilo.shell manage AI provider credentials.",
	);
}

function explainOAuthFailure(error: unknown, fallback: string): never {
	if (error instanceof KernelError) throw error;
	const message = error instanceof Error && error.message ? error.message : fallback;
	throw new KernelError("BUSINESS", message, { cause: error });
}

interface AccountKey {
	readonly signedIn: boolean | null;
	readonly organizationId: string | null;
	readonly accountVersion: string | null;
}

/** Who is signed in and in which organisation; an unread profile keeps the last organisation. */
function accountKey(state: AccountState, previous: AccountKey | undefined): AccountKey {
	return {
		signedIn: state.signedIn,
		organizationId: state.profile ? state.profile.currentOrgId : (previous?.organizationId ?? null),
		accountVersion: state.profile
			? (state.profile.accountVersion ?? null)
			: (previous?.accountVersion ?? null),
	};
}

/** The outputs Kilo reserves in a saved provider, by model id: a context without a max output. */
function reservedOutputs(provider: CustomAiProvider): Record<string, number> {
	return Object.fromEntries(
		provider.models.flatMap(({ modelId, contextWindow, maxOutputTokens }) =>
			contextWindow !== undefined && maxOutputTokens === undefined
				? [[modelId, reservedOutput(contextWindow)] as const]
				: [],
		),
	);
}

/** The limits a saved provider took from its server, by model id. */
function limitsFromServer(provider: CustomAiProvider): Record<string, number> {
	return Object.fromEntries(
		provider.models.flatMap(({ modelId, contextWindow, detectedContextWindow }) =>
			contextWindow !== undefined && contextWindow === detectedContextWindow
				? [[modelId, contextWindow] as const]
				: [],
		),
	);
}

export async function activateModels(sdk: PluginSdk, options: ModelsOptions): Promise<void> {
	const now = options.now ?? Date.now;
	const emptyListRetryMs = options.emptyListRetryMs ?? 1_000;
	const preferences = await openModelPreferences(
		mainHost(sdk).storage,
		options.savedPreferences ?? {},
		sdk.logger,
	);
	const derivedLimits = openDerivedLimits(mainHost(sdk).storage);
	let exclusiveTail: Promise<void> = Promise.resolve();
	let providerRevision = 0;
	/** Runs a config change with no other change or sync write in between. */
	const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
		const run = exclusiveTail.then(task, task);
		exclusiveTail = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	};
	const contextLimits = createContextLimitSync({
		fetch: options.fetch,
		env: options.env,
		derived: derivedLimits,
		logger: sdk.logger,
		managedElsewhere: (aiProviderId) =>
			aiProviderId === KILO_AI_PROVIDER_ID || contributedAiProviders().has(aiProviderId),
		chatsWorking,
		exclusive,
		revision: () => providerRevision,
		reread: (skipCheck = false) => readAiProviders(false, { skipSyncCheck: skipCheck }),
	});

	let gatewayRead: Promise<void> | undefined;
	let reading: Promise<void> | undefined;
	let readAgain = false;
	let skipNextSyncCheck = 0;
	/** A read is waiting for the server, so the server becoming ready needs no read of its own. */
	let connecting = false;
	let startServerOnNextRead = false;
	let emptyListReads = 0;
	/** Counts changes of signed-in account or organisation, to tell which read settles one. */
	let accountChanges = 0;
	let emptyListTimer: ReturnType<typeof setTimeout> | undefined;
	const oauthControllers = new Map<string, AbortController>();
	const abortOAuth = (aiProviderId: string) => {
		const controller = oauthControllers.get(aiProviderId);
		if (!controller) return;
		oauthControllers.delete(aiProviderId);
		controller.abort();
	};
	sdk.onDispose(() => {
		clearTimeout(emptyListTimer);
		contextLimits.dispose();
		for (const controller of oauthControllers.values()) controller.abort();
		oauthControllers.clear();
	});

	const initialState: ModelsState = {
		ready: false,
		followingAccount: false,
		aiProviders: {},
		models: {},
		defaults: {},
		preferences: preferences.snapshot(),
		gatewayCatalog: { details: [], fetchedAt: null },
	};

	let modelsCtx: DomainObjectContext<typeof Models> | undefined;
	const models = sdk.domainObjects.provide(Models, (ctx) => {
		modelsCtx = ctx;
		return {
			initialState,
			methods: {
				refresh: () => readAiProviders(true),
				refreshGatewayCatalog: (): Promise<void> | undefined => {
					const { fetchedAt } = ctx.state.gatewayCatalog;
					if (fetchedAt !== null && now() - fetchedAt < GATEWAY_CATALOG_FRESH_MS) return;
					gatewayRead ??= fetchGatewayModelDetails(options.fetch)
						.then((details) =>
							ctx.update((state) => ({ ...state, gatewayCatalog: { details, fetchedAt: now() } })),
						)
						.finally(() => {
							gatewayRead = undefined;
						});
					return gatewayRead;
				},
				remember: (input) => setPreferences(preferences.remember(input)),
				recordRecent: (model) => setPreferences(preferences.recordRecent(model)),
				setFavorite: ({ favorite, ...model }) =>
					setPreferences(preferences.setFavorite(model, favorite)),
				setAutoFreeModels: ({ enabled }) => setPreferences(preferences.setAutoFreeModels(enabled)),
				connectAiProvider: async ({ aiProviderId, apiKey, metadata }, caller) => {
					assertCredentialCaller(caller);
					assertManagedHere(aiProviderId);
					await mutate((client) => connectAiProvider(client, aiProviderId, apiKey, metadata));
				},
				authorizeAiProviderOAuth: async ({ aiProviderId, method, inputs }, caller) => {
					assertCredentialCaller(caller);
					assertManagedHere(aiProviderId);
					const client = await connectClient();
					try {
						return await authorizeAiProviderOAuth(client, aiProviderId, method, inputs);
					} catch (error) {
						explainOAuthFailure(error, "Could not start authorization.");
					}
				},
				completeAiProviderOAuth: async ({ aiProviderId, method, code }, caller) => {
					assertCredentialCaller(caller);
					assertManagedHere(aiProviderId);
					abortOAuth(aiProviderId);
					const controller = new AbortController();
					oauthControllers.set(aiProviderId, controller);
					try {
						const client = await connectClient();
						await completeAiProviderOAuth(client, aiProviderId, method, code, controller.signal);
					} catch (error) {
						if (controller.signal.aborted) {
							throw new KernelError("BUSINESS", "Authorization cancelled.");
						}
						explainOAuthFailure(error, "Authorization failed.");
					} finally {
						if (oauthControllers.get(aiProviderId) === controller) {
							oauthControllers.delete(aiProviderId);
						}
					}
					await mutate((client) => client.disposeInstances());
				},
				cancelAiProviderOAuth: ({ aiProviderId }, caller) => {
					assertCredentialCaller(caller);
					abortOAuth(aiProviderId);
				},
				disconnectAiProvider: async ({ aiProviderId }, caller) => {
					assertCredentialCaller(caller);
					assertManagedHere(aiProviderId);
					abortOAuth(aiProviderId);
					await mutate((client) =>
						disconnectAiProvider(client, aiProviderId, () => {
							derivedLimits.contexts.replace(aiProviderId, {});
							derivedLimits.outputs.replace(aiProviderId, {});
						}),
					);
				},
				saveCustomAiProvider: async (provider, caller) => {
					assertCredentialCaller(caller);
					assertManagedHere(provider.aiProviderId);
					const existing = ctx.state.aiProviders[provider.aiProviderId];
					if (existing && existing.source !== "custom") {
						throw new KernelError(
							"CONFLICT",
							`"${provider.aiProviderId}" is already an AI provider; choose another id.`,
						);
					}
					await mutate((client) =>
						saveCustomAiProvider(client, provider, () => {
							derivedLimits.contexts.replace(provider.aiProviderId, limitsFromServer(provider));
							derivedLimits.outputs.replace(provider.aiProviderId, reservedOutputs(provider));
						}),
					);
				},
				customAiProvider: async ({ aiProviderId }, caller) => {
					assertCredentialCaller(caller);
					const client = await connectClient();
					return exclusive(async () => {
						const provider = await readCustomAiProvider(client, aiProviderId);
						return provider && withLimitOrigins(provider);
					});
				},
				detectCustomModelContext: async (input, caller) => {
					assertCredentialCaller(caller);
					const contextWindows = await readServerContextLimits(await withServerCredentials(input), {
						fetch: options.fetch,
						env: options.env,
					});
					return { contextWindows };
				},
				listCustomModels: async (input, caller) => {
					assertCredentialCaller(caller);
					const models = await listServerModels(await withServerCredentials(input), {
						fetch: options.fetch,
						env: options.env,
					});
					return { modelIds: models.map((model) => model.id) };
				},
				presentEnv: ({ names }, caller) => {
					assertCredentialCaller(caller);
					return { names: presentEnvNames(names, options.env) };
				},
			},
			start() {
				followServer(ctx);
				followAccount(ctx);
				followAiProviderContributions(ctx);
				followChats(ctx);
			},
		};
	});

	function setPreferences(next: ModelsState["preferences"]): void {
		models.update((state) => ({ ...state, preferences: next }));
	}

	function contributedAiProviders(): Set<string> {
		return new Set(
			sdk.extensions
				.list(AiProviderPoint)
				.map((contribution) => contribution.metadata.aiProviderId),
		);
	}

	function contributedContextWindows(): Record<string, Readonly<Record<string, number>>> {
		const windows: Record<string, Readonly<Record<string, number>>> = {};
		for (const contribution of sdk.extensions.list(AiProviderPoint)) {
			const stated = contribution.implementation?.read()?.contextWindows;
			if (stated) windows[contribution.metadata.aiProviderId] = stated;
		}
		return windows;
	}

	/** The provider as the form shows it: which contexts are the server's, and no output Kilo reserved. */
	function withLimitOrigins(provider: CustomAiProvider): CustomAiProvider {
		const { aiProviderId } = provider;
		return {
			...provider,
			models: provider.models.map(({ maxOutputTokens, ...model }) => {
				const { modelId, contextWindow } = model;
				const isDetected =
					contextWindow !== undefined &&
					contextWindow === derivedLimits.contexts.get(aiProviderId, modelId);
				const isTheirs =
					maxOutputTokens !== undefined &&
					maxOutputTokens !== derivedLimits.outputs.get(aiProviderId, modelId);
				return {
					...model,
					...(isDetected ? { detectedContextWindow: contextWindow } : {}),
					...(isTheirs ? { maxOutputTokens } : {}),
				};
			}),
		};
	}

	/** The request with the credentials its server may get; only a saved provider has stored ones. */
	async function withServerCredentials<
		Input extends {
			readonly aiProviderId?: string | undefined;
			readonly baseUrl: string;
			readonly apiKey?: string | undefined;
			readonly headers?: Readonly<Record<string, string>> | undefined;
		},
	>(input: Input) {
		const { aiProviderId } = input;
		if (aiProviderId === undefined) {
			return { ...input, apiKey: input.apiKey?.trim() || undefined };
		}
		const keepsKey = input.apiKey === undefined || input.apiKey === MASKED_API_KEY;
		const hasHeaders = input.headers !== undefined && Object.keys(input.headers).length > 0;
		if (!keepsKey && !hasHeaders) {
			return { ...input, apiKey: input.apiKey?.trim() || undefined };
		}
		const credentials = await customServerCredentials(await connectClient(), {
			...input,
			aiProviderId,
		});
		return { ...input, ...credentials };
	}

	function contributedProviderInfo(): {
		baseUrls: Record<string, string>;
		envSources: Record<string, string>[];
	} {
		const baseUrls = Object.create(null) as Record<string, string>;
		const envSources: Record<string, string>[] = [];
		for (const contribution of sdk.extensions.list(AiProviderPoint)) {
			try {
				const config = contribution.implementation?.read();
				if (!config) continue;
				const options = config.entry.options;
				if (options && typeof options === "object" && !Array.isArray(options)) {
					const baseURL = (options as Record<string, unknown>).baseURL;
					if (typeof baseURL === "string") baseUrls[contribution.metadata.aiProviderId] = baseURL;
				}
				const env = stringEnv(config.env);
				if (env) envSources.push(env);
			} catch {
				// A failing contribution is skipped rather than breaking every provider's classification.
			}
		}
		return { baseUrls, envSources };
	}

	/**
	 * The environment Kilo resolves `{env:NAME}` against, mirroring the server's
	 * inherited-env scrubbing and reserved-key filtering. Contributed values use
	 * last-write-wins by contribution recency on the server; that order lives in
	 * the agent's env manager, so conflicting values here stay unresolved rather
	 * than risk classifying with a value the server does not use.
	 */
	function providerResolutionEnv(
		contributedEnvSources: readonly Readonly<Record<string, string>>[],
	): Record<string, string | undefined> {
		const env = scrubInheritedServerEnv(options.env ?? process.env);
		const sources: Record<string, string>[] = [];
		for (const contribution of sdk.extensions.list(ServerEnv)) {
			try {
				const values = stringEnv(contribution.implementation?.read());
				if (values) sources.push(sanitizeContributedEnv(values).env);
			} catch {
				// A failing server-env contribution is skipped.
			}
		}
		for (const source of contributedEnvSources) sources.push(sanitizeContributedEnv(source).env);
		const valuesByName = new Map<string, Set<string>>();
		for (const source of sources) {
			for (const [name, value] of Object.entries(source)) {
				const values = valuesByName.get(name) ?? new Set<string>();
				values.add(value);
				valuesByName.set(name, values);
			}
		}
		for (const [name, values] of valuesByName) {
			if (values.size === 1) env[name] = [...values][0];
			else delete env[name];
		}
		return env;
	}

	function assertManagedHere(aiProviderId: string): void {
		if (aiProviderId === KILO_AI_PROVIDER_ID) {
			throw new KernelError("BUSINESS", "Kilo's gateway is connected by signing in to Kilo.");
		}
		if (contributedAiProviders().has(aiProviderId)) {
			throw new KernelError(
				"BUSINESS",
				`"${aiProviderId}" is managed by the plugin that provides it.`,
			);
		}
	}

	async function connectClient(): Promise<KiloModelsClient> {
		const server = modelsCtx!.domainObjects.get(KiloServer);
		if (!server) throw new KernelError("UNAVAILABLE", "The Kilo server isn't available.");
		return options.createClient(await server.methods.connect(undefined));
	}

	async function mutate(change: (client: KiloModelsClient) => Promise<void>): Promise<void> {
		const client = await connectClient();
		await exclusive(async () => {
			await change(client);
			providerRevision += 1;
		});
		await readAiProviders(true).catch((error: unknown) => {
			sdk.logger.warn("Could not read the AI providers after a change", error);
		});
	}

	/** Coalesces reads: one at a time, and one more after it for triggers that came during it. */
	function readAiProviders(
		startServer: boolean,
		{ skipSyncCheck = false }: { readonly skipSyncCheck?: boolean } = {},
	): Promise<void> {
		startServerOnNextRead ||= startServer;
		if (reading) {
			if (skipSyncCheck) {
				// The read after a limits write gets one of its own, which starts no sync run.
				return reading
					.catch(() => undefined)
					.then(() => readAiProviders(startServer, { skipSyncCheck }));
			}
			readAgain = true;
			return reading;
		}
		if (skipSyncCheck) skipNextSyncCheck += 1;
		reading = (async () => {
			try {
				let failure: unknown;
				do {
					readAgain = false;
					const start = startServerOnNextRead;
					startServerOnNextRead = false;
					const skip = skipNextSyncCheck > 0;
					if (skip) skipNextSyncCheck -= 1;
					failure = await readOnce(start, accountChanges, skip).then(
						() => undefined,
						(error: unknown) => error ?? new Error("The AI providers could not be read."),
					);
				} while (readAgain);
				if (failure) throw failure;
			} finally {
				reading = undefined;
			}
		})();
		return reading;
	}

	/** `forAccount` is the account change it reads for; a later change keeps following. */
	async function readOnce(
		startServer: boolean,
		forAccount: number,
		skipSyncCheck: boolean,
	): Promise<void> {
		const server = modelsCtx!.domainObjects.get(KiloServer);
		if (!startServer && server?.getState().status !== "ready") return;
		connecting = true;
		const client = await connectClient().finally(() => {
			connecting = false;
		});
		const [list, config, authMethods] = await Promise.all([
			client.listAiProviders(),
			client.readGlobalConfig(),
			client.listAiProviderAuthMethods(),
		]);
		if (list.all.length === 0 && emptyListReads < EMPTY_LIST_RETRIES) {
			emptyListReads += 1;
			clearTimeout(emptyListTimer);
			emptyListTimer = setTimeout(readAutomatically, emptyListRetryMs);
			return;
		}
		emptyListReads = 0;
		const contributedProvider = contributedProviderInfo();
		const mapped = mapAiProviderList({
			list,
			config,
			contributed: contributedAiProviders(),
			contributedContextWindows: contributedContextWindows(),
			contributedBaseUrls: contributedProvider.baseUrls,
			env: providerResolutionEnv(contributedProvider.envSources),
			authMethods,
		});
		models.update(({ configuredModel: _previous, ...state }) => ({
			...state,
			ready: true,
			followingAccount: state.followingAccount && forAccount !== accountChanges,
			...mapped,
		}));
		if (!skipSyncCheck) contextLimits.check({ client, list, config });
	}

	function readAutomatically(): void {
		readAiProviders(false).catch((error: unknown) => {
			sdk.logger.warn("Could not read the AI providers", error);
		});
	}

	function followServer(ctx: DomainObjectContext<typeof Models>): void {
		ctx.domainObjects.track(KiloServer, {
			added(server) {
				let status = server.getState().status;
				if (status === "ready") readAutomatically();
				server.subscribe((next) => {
					const becameReady = next.status === "ready" && status !== "ready";
					status = next.status;
					if (becameReady && !connecting) readAutomatically();
				});
			},
			removed() {},
		});
	}

	function followAccount(ctx: DomainObjectContext<typeof Models>): void {
		ctx.domainObjects.track(KiloAccount, {
			added(account) {
				let key = accountKey(account.getState(), undefined);
				account.subscribe((state) => {
					const next = accountKey(state, key);
					if (
						next.signedIn === key.signedIn &&
						next.organizationId === key.organizationId &&
						next.accountVersion === key.accountVersion
					)
						return;
					key = next;
					// Synchronously: see the design comment.
					accountChanges += 1;
					models.update((current) => ({ ...current, followingAccount: true }));
					readAutomatically();
				});
			},
			removed() {},
		});
	}

	/** Unknown while the chats are still being read, which counts as working. */
	function chatsWorking(): boolean {
		const chats = modelsCtx?.domainObjects.get(Chats)?.getState();
		if (!chats) return false;
		return (
			!chats.ready || Object.values(chats.chats).some((chat) => chat.activity.status !== "idle")
		);
	}

	function followChats(ctx: DomainObjectContext<typeof Models>): void {
		ctx.domainObjects.track(Chats, {
			added(chats) {
				chats.subscribe(() => {
					if (!chatsWorking()) contextLimits.chatsIdle();
				});
			},
			removed() {},
		});
	}

	function followAiProviderContributions(ctx: DomainObjectContext<typeof Models>): void {
		let contributed = [...contributedAiProviders()].toSorted().join("\n");
		ctx.extensions.subscribe(AiProviderPoint, () => {
			const next = [...contributedAiProviders()].toSorted().join("\n");
			if (next === contributed) return;
			contributed = next;
			readAutomatically();
		});
	}
}
