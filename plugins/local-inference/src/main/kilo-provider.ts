import type { AiProviderSource } from "@kilo-desktop/plugin-core/contracts";

import { LOOPBACK_HOST } from "../shared/settings/server-settings";
import type { KiloCapability } from "./inference/LocalInferenceService";
import { LLAMA_API_KEY_ENV, LLAMA_BASE_URL_ENV } from "./integrations/kilo-constants";

function originOf(entry: Readonly<Record<string, unknown>>): string | undefined {
	const options = entry.options;
	if (typeof options !== "object" || options === null) return undefined;
	const baseURL = (options as { baseURL?: unknown }).baseURL;
	if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return undefined;
	const url = new URL(baseURL);
	if (url.protocol !== "http:" || url.hostname !== LOOPBACK_HOST) return undefined;
	return url.origin;
}

/**
 * The provider entry the service publishes, as kilo.core's `ai-provider`
 * source: `kilo` is what the service writes through (origin's capability
 * shape), `source` what kilo.core reads. The router's API key and proxy
 * origin go with the entry as its env, so `serverEnv` keeps nothing.
 */
export function createKiloProvider(apiKey: () => string): {
	readonly kilo: KiloCapability;
	readonly source: AiProviderSource;
} {
	let entry: Readonly<Record<string, unknown>> | undefined;
	const listeners = new Set<() => void>();
	const publish = async (next: Readonly<Record<string, unknown>> | undefined) => {
		entry = next;
		for (const listener of listeners) listener();
	};
	return {
		kilo: {
			kiloService: {
				serverEnv: { contribute: () => () => undefined },
				providerConfig: {
					set: (_source, _provider, next) => publish(next),
					replace: (_source, _provider, next) => publish(next),
					remove: () => publish(undefined),
				},
			},
		},
		source: {
			read: () => {
				if (!entry) return undefined;
				const origin = originOf(entry);
				return {
					entry,
					env: {
						[LLAMA_API_KEY_ENV]: apiKey(),
						...(origin ? { [LLAMA_BASE_URL_ENV]: origin } : {}),
					},
				};
			},
			subscribe: (onChange) => {
				listeners.add(onChange);
				return () => listeners.delete(onChange);
			},
		},
	};
}
