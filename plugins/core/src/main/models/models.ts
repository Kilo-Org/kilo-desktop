import {
	KernelError,
	mainHost,
	type DomainObjectContext,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import {
	AiProviderSourcePoint,
	KiloAccount,
	KiloServer,
	Models,
	type AccountState,
	type ModelsState,
} from "../../contracts";
import { mapAiProviderList } from "./ai-provider-list";
import { provideAiProviders } from "./ai-providers";
import {
	contributedAiProviders,
	contributedContextWindows,
	contributedProviderInfo,
	providerResolutionEnv,
} from "./contributed-ai-providers";
import { fetchGatewayModelDetails, GATEWAY_CATALOG_FRESH_MS } from "./gateway-catalog";
import type { CreateKiloModelsClient, KiloModelsClient } from "./kilo-models-client";
import { openModelPreferences, type SavedPreferenceSources } from "./preferences";

/**
 * The `kilo.core/models` domain object: every model the app can use and the
 * user's choices among them. It also reads for `kilo.core/ai-providers`
 * (`ai-providers.ts`), since one read of the Kilo server answers for both; the
 * AI providers are updated first, so a model's is always there before it is.
 *
 * AI providers and models are read from the running Kilo server
 * (`provider.list` and the user's global config), through kilo.core's own
 * `kilo.core/server` connection. Reads happen when the server becomes ready,
 * on `refresh()`, after this area's own mutations, when the signed-in
 * account or its organisation changes (`kilo.core/account`, optional) and
 * when `kilo.core/ai-provider-source` contributions change. Reads never overlap:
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
 * Preferences live in kilo.core's kv (see `preferences.ts`); the gateway
 * catalog is public presentation data, read on demand and shared by every
 * window, with concurrent refreshes sharing one read.
 */

export interface ModelsOptions {
	/** A client for the running Kilo server's model API. */
	readonly createClient: CreateKiloModelsClient;
	/** Reads Kilo's public gateway catalog. */
	readonly fetch: typeof globalThis.fetch;
	/** The predecessors' saved preferences, adopted once. */
	readonly savedPreferences?: SavedPreferenceSources;
	/** The environment `presentEnv` checks. */
	readonly env?: NodeJS.ProcessEnv;
	readonly now?: () => number;
	/** Wait before reading an empty AI provider list again. */
	readonly emptyListRetryMs?: number;
}

const EMPTY_LIST_RETRIES = 5;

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

export async function activateModels(sdk: PluginSdk, options: ModelsOptions): Promise<void> {
	const now = options.now ?? Date.now;
	const emptyListRetryMs = options.emptyListRetryMs ?? 1_000;
	const preferences = await openModelPreferences(
		mainHost(sdk).storage,
		options.savedPreferences ?? {},
		sdk.logger,
	);

	let gatewayRead: Promise<void> | undefined;
	let reading: Promise<void> | undefined;
	let readAgain = false;
	/** A read is waiting for the server, so the server becoming ready needs no read of its own. */
	let connecting = false;
	let startServerOnNextRead = false;
	let emptyListReads = 0;
	/** Counts changes of signed-in account or organisation, to tell which read settles one. */
	let accountChanges = 0;
	let emptyListTimer: ReturnType<typeof setTimeout> | undefined;
	sdk.onDispose(() => clearTimeout(emptyListTimer));

	const initialState: ModelsState = {
		ready: false,
		followingAccount: false,
		models: {},
		defaults: {},
		preferences: preferences.snapshot(),
		gatewayCatalog: { details: [], fetchedAt: null },
	};

	const aiProviders = provideAiProviders(sdk, {
		connect: connectClient,
		change: mutate,
		refresh: () => readAiProviders(true),
		env: options.env,
	});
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
			},
			start() {
				followServer(ctx);
				followAccount(ctx);
				followAiProviderContributions(ctx);
			},
		};
	});

	function setPreferences(next: ModelsState["preferences"]): void {
		models.update((state) => ({ ...state, preferences: next }));
	}

	async function connectClient(): Promise<KiloModelsClient> {
		const server = modelsCtx!.domainObjects.get(KiloServer);
		if (!server) throw new KernelError("UNAVAILABLE", "The Kilo server isn't available.");
		return options.createClient(await server.methods.connect(undefined));
	}

	async function mutate(change: (client: KiloModelsClient) => Promise<void>): Promise<void> {
		await change(await connectClient());
		await readAiProviders(true).catch((error: unknown) => {
			sdk.logger.warn("Could not read the AI providers after a change", error);
		});
	}

	/** Coalesces reads: one at a time, and one more after it for triggers that came during it. */
	function readAiProviders(startServer: boolean): Promise<void> {
		startServerOnNextRead ||= startServer;
		if (reading) {
			readAgain = true;
			return reading;
		}
		reading = (async () => {
			try {
				let failure: unknown;
				do {
					readAgain = false;
					const start = startServerOnNextRead;
					startServerOnNextRead = false;
					failure = await readOnce(start, accountChanges).then(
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
	async function readOnce(startServer: boolean, forAccount: number): Promise<void> {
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
		const contributedProvider = contributedProviderInfo(sdk);
		const { aiProviders: byId, ...mapped } = mapAiProviderList({
			list,
			config,
			contributed: contributedAiProviders(sdk),
			contributedContextWindows: contributedContextWindows(sdk),
			contributedBaseUrls: contributedProvider.baseUrls,
			env: providerResolutionEnv(sdk, options.env, contributedProvider.envSources),
			authMethods,
		});
		const announce = aiProviders.publish(byId);
		models.update(({ configuredModel: _previous, ...state }) => ({
			...state,
			ready: true,
			followingAccount: state.followingAccount && forAccount !== accountChanges,
			...mapped,
		}));
		announce();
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

	function followAiProviderContributions(ctx: DomainObjectContext<typeof Models>): void {
		let contributed = [...contributedAiProviders(sdk)].toSorted().join("\n");
		ctx.extensions.subscribe(AiProviderSourcePoint, () => {
			const next = [...contributedAiProviders(sdk)].toSorted().join("\n");
			if (next === contributed) return;
			contributed = next;
			readAutomatically();
		});
	}
}
