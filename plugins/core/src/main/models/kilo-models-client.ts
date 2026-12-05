import type {
	CredentialEntry,
	FormField,
	IntegrationAttemptStatus,
	IntegrationInfo,
	ModelInfo as KiloModelInfo,
	ProviderInfo,
} from "@kilocode/client";
import { KiloGatewayRpc } from "@kilocode/schema/kilocode/gateway";
import { KiloSettingsRpc } from "@kilocode/schema/kilocode/settings";

import { KernelError } from "@kilo-desktop/kernel";

import type { ServerConnection } from "../../contracts";
import { callLocationRpc, createServerClient, locationPluginsReady } from "../agent/server-client";

/**
 * The part of the Kilo v2 server's API the models area uses, so tests can fake
 * it. Wire shapes keep Kilo's own names (`providerID`) and never leave this
 * area: `ai-provider-list.ts` converts them to the contract's.
 */
export interface KiloModelsClient {
	readCatalog(): Promise<KiloCatalog>;
	/** The user's global Kilo config file (`kilocode.settings` `global`). */
	readGlobalConfig(): Promise<KiloGlobalConfig>;
	/** Sets keys in the user's global config at their leaf paths; a `null` value removes. */
	updateGlobalConfig(set: Readonly<Record<string, unknown>>): Promise<void>;
	/** Stores an API key (and optional form answers) as the AI provider's integration credential. */
	setApiKey(
		aiProviderId: string,
		key: string,
		metadata?: Readonly<Record<string, string>>,
	): Promise<void>;
	/** Starts an OAuth authorization flow for a provider's declared auth method index. */
	authorizeAiProviderOAuth(
		aiProviderId: string,
		method: number,
		inputs?: Readonly<Record<string, string>>,
	): Promise<KiloProviderOAuthAuthorization>;
	/** Completes an in-flight OAuth flow (code submission or polling until complete/aborted). */
	completeAiProviderOAuth(
		aiProviderId: string,
		method: number,
		code?: string,
		signal?: AbortSignal,
	): Promise<void>;
	/** Removes every credential stored for the AI provider's integration. */
	removeApiKey(aiProviderId: string): Promise<void>;
	/** Reloads the server's locations so they pick up credentials and config. */
	reload(): Promise<void>;
	/**
	 * Calls `onChange` whenever Kilo announces a change to its providers, models,
	 * integrations or credentials, and when the event stream (re)connects (it
	 * has no replay, so a change may have been missed), until `signal` aborts.
	 */
	watchCatalog(onChange: () => void, signal: AbortSignal): Promise<void>;
}

/** The events that change what `readCatalog` answers. */
const CATALOG_EVENTS = [
	"provider.updated",
	"model.updated",
	"integration.updated",
	"credential.updated",
	"credential.switched",
] as const;

const OAUTH_POLL_MS = 1_000;

export type CreateKiloModelsClient = (connection: ServerConnection) => KiloModelsClient;

export interface KiloProviderOAuthAuthorization {
	readonly url: string;
	readonly method: "auto" | "code";
	readonly instructions: string;
}

/** The AI providers Kilo has enabled (`provider.list`), the fields read here. */
export type KiloProvider = Pick<ProviderInfo, "id" | "name" | "activation"> & {
	readonly integrationID?: string | undefined;
};

/** A model of an enabled AI provider (`model.list`), the fields read here. */
export type KiloModel = Pick<
	KiloModelInfo,
	"id" | "providerID" | "name" | "capabilities" | "enabled" | "limit"
> & {
	readonly variants: readonly { readonly id: string }[];
	readonly cost: readonly {
		readonly tier?: unknown;
		readonly input: number;
		readonly output: number;
	}[];
};

export type KiloIntegrationMethod =
	| {
			readonly type: "oauth";
			readonly id: string;
			readonly label: string;
			readonly form?: readonly FormField[] | undefined;
	  }
	| {
			readonly type: "key";
			readonly label?: string | undefined;
			readonly form?: readonly FormField[] | undefined;
	  }
	| { readonly type: "env"; readonly names?: readonly string[] | undefined }
	| { readonly type: string; readonly names?: readonly string[] | undefined };

export type KiloIntegrationConnection =
	| { readonly type: "credential"; readonly method?: "key" | "oauth" | "external" | undefined }
	| { readonly type: "env" };

/** Every AI provider Kilo knows how to connect (`integration.list`), the fields read here. */
export type KiloIntegration = Pick<IntegrationInfo, "id" | "name"> & {
	readonly metadata?: Readonly<Record<string, unknown>> | undefined;
	readonly methods: readonly KiloIntegrationMethod[];
	readonly connections: readonly KiloIntegrationConnection[];
};

/** Kilo's gateway catalog entry (`kilocode.gateway.models`), the fields read here. */
export interface KiloGatewayModel {
	readonly id: string;
	readonly isFree: boolean;
	readonly recommended?: boolean | undefined;
	readonly recommendedIndex?: number | undefined;
	readonly description?: string | undefined;
	readonly reasoning?: boolean | undefined;
	readonly hasUserByokAvailable?: boolean | undefined;
}

export interface KiloCatalog {
	readonly providers: readonly KiloProvider[];
	readonly models: readonly KiloModel[];
	readonly integrations: readonly KiloIntegration[];
	/** The model new sessions start with, when Kilo has one. */
	readonly defaultModel: { readonly providerID: string; readonly id: string } | null;
	/** Empty when the gateway's catalog could not be read. */
	readonly gateway: readonly KiloGatewayModel[];
}

/** The user's global Kilo config, the fields read here. */
export interface KiloGlobalConfig {
	readonly providers?: Readonly<Record<string, unknown>>;
	/** `<providerID>/<id>`, or `{ providerID, id }`. */
	readonly model?: unknown;
}

interface PendingOAuthAttempt {
	readonly integrationID: string;
	readonly attemptID: string;
	readonly mode: "auto" | "code";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new Error("Authorization cancelled."));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new Error("Authorization cancelled."));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function attemptFailure(attempt: IntegrationAttemptStatus): Error {
	if (attempt.status === "failed") return new Error(attempt.message || "Authorization failed.");
	if (attempt.status === "expired")
		return new Error("The authorization code expired. Start again.");
	return new Error("Authorization did not complete.");
}

/** Filters an integration's interactive auth methods (`oauth` and `key`) in stable order. */
export function authMethodsOf(
	integration: Pick<KiloIntegration, "methods"> | undefined,
): readonly Extract<KiloIntegrationMethod, { type: "oauth" | "key" }>[] {
	if (!integration) return [];
	return integration.methods.filter(
		(method): method is Extract<KiloIntegrationMethod, { type: "oauth" | "key" }> =>
			method.type === "oauth" || method.type === "key",
	);
}

/** The models API of a running Kilo v2 server, in kilo.core's global directory's location. */
export function createKiloModelsClient(connection: ServerConnection): KiloModelsClient {
	const server = createServerClient(connection);
	const directory = connection.globalDirectory;
	const location = { location: { directory } };
	const gateway = server.rpc(KiloGatewayRpc.Definition);
	const settings = server.rpc(KiloSettingsRpc.Definition);
	const rpc = <T>(call: () => Promise<T>) => callLocationRpc(server, directory, call);
	const pendingOAuth = new Map<string, PendingOAuthAttempt>();
	const integrationOf = async (aiProviderId: string): Promise<string> => {
		const { data } = await server.provider.list(location);
		return data.find((provider) => provider.id === aiProviderId)?.integrationID ?? aiProviderId;
	};
	const credentialsOf = async (integrationID: string): Promise<CredentialEntry[]> =>
		(await server.credential.list()).filter((entry) => entry.integrationID === integrationID);

	return {
		async readCatalog() {
			const [providers, models, integrations, defaultModel, catalog] = await Promise.all([
				server.provider.list(location),
				server.model.list(location),
				server.integration.list(location),
				server.model.default(location),
				// The gateway's own extras (free, ranking); its models are listed either way.
				rpc(() => gateway.models({}, location)).catch(() => []),
			]);
			return {
				providers: providers.data,
				models: models.data,
				integrations: integrations.data,
				defaultModel: defaultModel.data
					? { providerID: defaultModel.data.providerID, id: defaultModel.data.id }
					: null,
				gateway: catalog,
			};
		},
		async readGlobalConfig() {
			const { document } = await rpc(() => settings.read({ scope: "global" }, location));
			return isRecord(document) ? (document as KiloGlobalConfig) : {};
		},
		async updateGlobalConfig(set) {
			await rpc(() =>
				settings.write({ scope: "global", set: set as Record<string, never> }, location),
			);
		},
		async setApiKey(aiProviderId, key, metadata) {
			await locationPluginsReady(server, directory);
			const hasMetadata = metadata !== undefined && Object.keys(metadata).length > 0;
			await server.integration.connect.key({
				integrationID: await integrationOf(aiProviderId),
				key,
				...(hasMetadata ? { answer: { ...metadata } } : {}),
				...location,
			});
		},
		async authorizeAiProviderOAuth(aiProviderId, method, inputs) {
			await locationPluginsReady(server, directory);
			const [integrationID, { data: integrations }] = await Promise.all([
				integrationOf(aiProviderId),
				server.integration.list(location),
			]);
			const target = integrations.find((entry) => entry.id === integrationID);
			const chosen = authMethodsOf(target)[method];
			if (!chosen || chosen.type !== "oauth") {
				throw new KernelError("BUSINESS", "This provider does not support OAuth authorization.");
			}
			const hasInputs = inputs !== undefined && Object.keys(inputs).length > 0;
			const { data: attempt } = await server.integration.oauth.connect({
				integrationID,
				methodID: chosen.id,
				...(hasInputs ? { answer: { ...inputs } } : {}),
				...location,
			});
			pendingOAuth.set(aiProviderId, {
				integrationID,
				attemptID: attempt.attemptID,
				mode: attempt.mode,
			});
			return {
				url: attempt.url,
				method: attempt.mode,
				instructions: attempt.instructions,
			};
		},
		async completeAiProviderOAuth(aiProviderId, _method, code, signal) {
			const pending = pendingOAuth.get(aiProviderId);
			if (!pending) {
				throw new KernelError("BUSINESS", "No OAuth authorization is in progress.");
			}
			const attempt = {
				integrationID: pending.integrationID,
				attemptID: pending.attemptID,
				...location,
			};
			const cancel = () => void server.integration.oauth.cancel(attempt).catch(() => undefined);
			signal?.addEventListener("abort", cancel, { once: true });
			try {
				if (code || pending.mode === "code") {
					await server.integration.oauth.complete(
						{ ...attempt, ...(code ? { code } : {}) },
						signal ? { signal } : undefined,
					);
					return;
				}
				for (;;) {
					const { data: status } = await server.integration.oauth
						.status(attempt, signal ? { signal } : undefined)
						.catch((error: unknown) => {
							signal?.throwIfAborted();
							throw error;
						});
					signal?.throwIfAborted();
					if (status.status === "complete") return;
					if (status.status !== "pending") throw attemptFailure(status);
					await delay(OAUTH_POLL_MS, signal);
				}
			} finally {
				signal?.removeEventListener("abort", cancel);
				if (pendingOAuth.get(aiProviderId) === pending) {
					pendingOAuth.delete(aiProviderId);
				}
			}
		},
		async removeApiKey(aiProviderId) {
			const credentials = await credentialsOf(await integrationOf(aiProviderId));
			await Promise.all(
				credentials.map((entry) => server.credential.remove({ credentialID: entry.id })),
			);
		},
		reload: () => server.location.reload(),
		async watchCatalog(onChange, signal) {
			for await (const _event of server.event.subscribe({ types: CATALOG_EVENTS, signal })) {
				onChange();
			}
		},
	};
}
