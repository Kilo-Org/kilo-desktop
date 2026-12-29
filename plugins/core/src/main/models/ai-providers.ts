import {
	KERNEL_OWNER,
	KernelError,
	type DomainObjectCaller,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import { AiProviders, CORE_PLUGIN_ID, KILO_AI_PROVIDER_ID, type AiProvider } from "../../contracts";
import {
	authorizeAiProviderOAuth,
	completeAiProviderOAuth,
	connectAiProvider,
	disconnectAiProvider,
	readCustomAiProvider,
	saveCustomAiProvider,
} from "./ai-provider-mutations";
import { contributedAiProviders } from "./contributed-ai-providers";
import type { KiloModelsClient } from "./kilo-models-client";
import { presentEnvNames } from "./present-env";

/** The running Kilo server, as the models area reaches it. */
export interface AiProvidersServer {
	connect(): Promise<KiloModelsClient>;
	/** Runs a change, then reads the AI providers and models again. */
	change(run: (client: KiloModelsClient) => Promise<void>): Promise<void>;
	refresh(): Promise<void>;
	/** The environment `presentEnv` checks. */
	readonly env: NodeJS.ProcessEnv | undefined;
}

export interface AiProvidersArea {
	/**
	 * Shows what a read found. Announce which became usable or stopped being
	 * with the returned function, once their models are shown too.
	 */
	publish(byId: Record<string, AiProvider>): () => void;
}

/** The plugins besides kilo.core that may change AI provider credentials. */
const CREDENTIAL_CALLERS: ReadonlySet<string> = new Set([CORE_PLUGIN_ID, "kilo.shell"]);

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

/**
 * The `kilo.core/ai-providers` domain object: the AI providers the app can
 * use, and connecting to them. Reading them is the models area's (see
 * `models.ts`), since one read of the Kilo server answers for both.
 *
 * Its methods hand credentials to Kilo, so all but `refresh` are refused to
 * every caller but kilo.core, kilo.shell and the main kernel. Kilo's gateway
 * and plugin-contributed AI providers are managed elsewhere (the account, the
 * contributing plugin) and refused too. One OAuth completion per AI provider
 * is in flight at a time; a new one, a cancel or a disconnect aborts it.
 */
export function provideAiProviders(sdk: PluginSdk, server: AiProvidersServer): AiProvidersArea {
	const oauthControllers = new Map<string, AbortController>();
	const abortOAuth = (aiProviderId: string) => {
		const controller = oauthControllers.get(aiProviderId);
		if (!controller) return;
		oauthControllers.delete(aiProviderId);
		controller.abort();
	};
	sdk.onDispose(() => {
		for (const controller of oauthControllers.values()) controller.abort();
		oauthControllers.clear();
	});

	function assertManagedHere(aiProviderId: string): void {
		if (aiProviderId === KILO_AI_PROVIDER_ID) {
			throw new KernelError("BUSINESS", "Kilo's gateway is connected by signing in to Kilo.");
		}
		if (contributedAiProviders(sdk).has(aiProviderId)) {
			throw new KernelError(
				"BUSINESS",
				`"${aiProviderId}" is managed by the plugin that provides it.`,
			);
		}
	}

	const provider = sdk.domainObjects.provide(AiProviders, (ctx) => ({
		initialState: { ready: false, byId: {} },
		methods: {
			refresh: () => server.refresh(),
			connect: async ({ aiProviderId, apiKey, metadata }, caller) => {
				assertCredentialCaller(caller);
				assertManagedHere(aiProviderId);
				await server.change((client) => connectAiProvider(client, aiProviderId, apiKey, metadata));
			},
			authorizeOAuth: async ({ aiProviderId, method, inputs }, caller) => {
				assertCredentialCaller(caller);
				assertManagedHere(aiProviderId);
				const client = await server.connect();
				try {
					return await authorizeAiProviderOAuth(client, aiProviderId, method, inputs);
				} catch (error) {
					explainOAuthFailure(error, "Could not start authorization.");
				}
			},
			completeOAuth: async ({ aiProviderId, method, code }, caller) => {
				assertCredentialCaller(caller);
				assertManagedHere(aiProviderId);
				abortOAuth(aiProviderId);
				const controller = new AbortController();
				oauthControllers.set(aiProviderId, controller);
				try {
					const client = await server.connect();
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
				await server.change((client) => client.disposeInstances());
			},
			cancelOAuth: ({ aiProviderId }, caller) => {
				assertCredentialCaller(caller);
				abortOAuth(aiProviderId);
			},
			disconnect: async ({ aiProviderId }, caller) => {
				assertCredentialCaller(caller);
				assertManagedHere(aiProviderId);
				abortOAuth(aiProviderId);
				await server.change((client) => disconnectAiProvider(client, aiProviderId));
			},
			saveCustom: async (provider, caller) => {
				assertCredentialCaller(caller);
				assertManagedHere(provider.aiProviderId);
				const existing = ctx.state.byId[provider.aiProviderId];
				if (existing && existing.source !== "custom") {
					throw new KernelError(
						"CONFLICT",
						`"${provider.aiProviderId}" is already an AI provider; choose another id.`,
					);
				}
				await server.change((client) => saveCustomAiProvider(client, provider));
			},
			custom: async ({ aiProviderId }, caller) => {
				assertCredentialCaller(caller);
				return readCustomAiProvider(await server.connect(), aiProviderId);
			},
			presentEnv: ({ names }, caller) => {
				assertCredentialCaller(caller);
				return { names: presentEnvNames(names, server.env) };
			},
		},
	}));

	return {
		publish(byId) {
			const { ready, byId: previous } = provider.state;
			provider.setState({ ready: true, byId });
			return () => {
				// The first read finds what was connected all along.
				if (!ready) return;
				for (const aiProviderId of new Set([...Object.keys(previous), ...Object.keys(byId)])) {
					const was = previous[aiProviderId]?.connected === true;
					const is = byId[aiProviderId]?.connected === true;
					if (was !== is) provider.emit(is ? "connected" : "disconnected", { aiProviderId });
				}
			};
		},
	};
}
