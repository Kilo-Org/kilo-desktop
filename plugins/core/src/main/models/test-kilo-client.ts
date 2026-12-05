import type {
	KiloCatalog,
	KiloGlobalConfig,
	KiloIntegration,
	KiloModel,
	KiloModelsClient,
	KiloProvider,
	KiloProviderOAuthAuthorization,
} from "./kilo-models-client";

export interface FakeKiloClient {
	readonly client: KiloModelsClient;
	readonly calls: {
		readonly set: {
			aiProviderId: string;
			key: string;
			metadata?: Readonly<Record<string, string>>;
		}[];
		readonly oauthAuthorize: {
			aiProviderId: string;
			method: number;
			inputs?: Readonly<Record<string, string>>;
		}[];
		readonly oauthComplete: {
			aiProviderId: string;
			method: number;
			code?: string;
		}[];
		readonly remove: string[];
		readonly update: Readonly<Record<string, unknown>>[];
		readonly order: string[];
		reload: number;
		list: number;
	};
	/** What `readCatalog` returns next. */
	catalog: KiloCatalog;
	config: KiloGlobalConfig;
	/** What `authorizeAiProviderOAuth` returns next. */
	oauthAuthorization: KiloProviderOAuthAuthorization;
	/** While set, `readCatalog` fails with it. */
	listError?: Error;
	/** While set, `readCatalog` waits for it. */
	listGate?: Promise<void>;
	/** While set, `authorizeAiProviderOAuth` fails with it. */
	oauthAuthorizeError?: Error;
	/** While set, `completeAiProviderOAuth` waits for it (and rejects on abort). */
	oauthCompleteGate?: Promise<void>;
	/** While set, `completeAiProviderOAuth` fails with it. */
	oauthCompleteError?: Error;
	/** Announces a catalog change to every watcher, as Kilo's event stream would. */
	announce(): void;
}

export const EMPTY_CATALOG: KiloCatalog = {
	providers: [],
	models: [],
	integrations: [],
	defaultModel: null,
	gateway: [],
};

/** A connected AI provider with its integration, as Kilo v2 lists them. */
export function provider(id: string, patch: Partial<KiloProvider> = {}): KiloProvider {
	return { id, name: id, activation: "enabled", integrationID: id, ...patch };
}

export function model(providerID: string, id: string, patch: Partial<KiloModel> = {}): KiloModel {
	return {
		id,
		providerID,
		name: id,
		capabilities: { tools: true, input: ["text"], output: ["text"] },
		enabled: true,
		limit: { context: 0, output: 0 },
		variants: [],
		cost: [],
		...patch,
	};
}

export function integration(id: string, patch: Partial<KiloIntegration> = {}): KiloIntegration {
	return { id, name: id, methods: [{ type: "key" }], connections: [], ...patch };
}

/** Merges a `kilocode.settings` leaf write: objects merge, `null` deletes, other values replace. */
function applySet(target: Record<string, unknown>, set: Readonly<Record<string, unknown>>) {
	const next: Record<string, unknown> = { ...target };
	for (const [key, value] of Object.entries(set)) {
		if (value === null) delete next[key];
		else if (value && typeof value === "object" && !Array.isArray(value)) {
			const existing = next[key];
			next[key] = applySet(
				existing && typeof existing === "object" && !Array.isArray(existing)
					? (existing as Record<string, unknown>)
					: {},
				value as Record<string, unknown>,
			);
		} else next[key] = value;
	}
	return next;
}

/** A Kilo v2 server's model API in memory. */
export function createFakeKiloClient(
	initial: {
		catalog?: Partial<KiloCatalog>;
		config?: KiloGlobalConfig;
		oauthAuthorization?: KiloProviderOAuthAuthorization;
	} = {},
): FakeKiloClient {
	const watchers = new Set<() => void>();
	const fake: FakeKiloClient = {
		calls: {
			set: [],
			oauthAuthorize: [],
			oauthComplete: [],
			remove: [],
			update: [],
			order: [],
			reload: 0,
			list: 0,
		},
		catalog: { ...EMPTY_CATALOG, ...initial.catalog },
		config: structuredClone(initial.config ?? {}),
		oauthAuthorization: initial.oauthAuthorization ?? {
			url: "https://auth.example.com/authorize",
			method: "auto",
			instructions: "Complete authorization in your browser.",
		},
		announce: () => {
			for (const watcher of watchers) watcher();
		},
		client: {
			readCatalog: async () => {
				fake.calls.list += 1;
				await fake.listGate;
				if (fake.listError) throw fake.listError;
				return fake.catalog;
			},
			readGlobalConfig: async () => fake.config,
			updateGlobalConfig: async (set) => {
				fake.calls.update.push(set);
				fake.calls.order.push("update");
				fake.config = applySet(fake.config as Record<string, unknown>, set) as KiloGlobalConfig;
			},
			setApiKey: async (aiProviderId, key, metadata) => {
				fake.calls.set.push({
					aiProviderId,
					key,
					...(metadata ? { metadata } : {}),
				});
				fake.calls.order.push("set");
			},
			authorizeAiProviderOAuth: async (aiProviderId, method, inputs) => {
				fake.calls.oauthAuthorize.push({
					aiProviderId,
					method,
					...(inputs ? { inputs } : {}),
				});
				fake.calls.order.push("oauthAuthorize");
				if (fake.oauthAuthorizeError) throw fake.oauthAuthorizeError;
				return fake.oauthAuthorization;
			},
			completeAiProviderOAuth: async (aiProviderId, method, code, signal) => {
				fake.calls.oauthComplete.push({
					aiProviderId,
					method,
					...(code ? { code } : {}),
				});
				fake.calls.order.push("oauthComplete");
				if (fake.oauthCompleteGate) {
					await new Promise<void>((resolve, reject) => {
						if (signal?.aborted) {
							reject(new Error("aborted"));
							return;
						}
						const onAbort = () => reject(new Error("aborted"));
						signal?.addEventListener("abort", onAbort, { once: true });
						void fake.oauthCompleteGate!.then(
							() => {
								signal?.removeEventListener("abort", onAbort);
								resolve();
							},
							(error: unknown) => {
								signal?.removeEventListener("abort", onAbort);
								reject(error);
							},
						);
					});
				}
				if (fake.oauthCompleteError) throw fake.oauthCompleteError;
			},
			removeApiKey: async (aiProviderId) => {
				fake.calls.remove.push(aiProviderId);
				fake.calls.order.push("remove");
			},
			reload: async () => {
				fake.calls.reload += 1;
				fake.calls.order.push("reload");
			},
			watchCatalog: (onChange, signal) =>
				new Promise<void>((resolve) => {
					watchers.add(onChange);
					signal.addEventListener("abort", () => {
						watchers.delete(onChange);
						resolve();
					});
				}),
		},
	};
	return fake;
}
