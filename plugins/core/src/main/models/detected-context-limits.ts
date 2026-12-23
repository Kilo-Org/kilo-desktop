import type { PluginStorage } from "@kilo-desktop/kernel";

/**
 * The context limits of custom AI providers' models that came from their
 * server, in kilo.core's kv (`models-detected-context`). Kilo's config has no
 * place to say where a limit came from: a saved limit equal to the one kept
 * here follows the server, and any other was set by a person and is theirs.
 */
export interface DetectedContextLimits {
	get(aiProviderId: string, modelId: string): number | undefined;
	/** Adds to what is kept for the provider. */
	record(aiProviderId: string, limits: Readonly<Record<string, number>>): void;
	/** Keeps only these for the provider; none forgets it. */
	replace(aiProviderId: string, limits: Readonly<Record<string, number>>): void;
}

interface PersistedLimits extends Record<string, unknown> {
	aiProviders: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export function openDetectedContextLimits(storage: PluginStorage): DetectedContextLimits {
	const store = storage.kv<PersistedLimits>({
		namespace: "models-detected-context",
		defaults: { aiProviders: {} },
	});
	const replace: DetectedContextLimits["replace"] = (aiProviderId, limits) => {
		const { [aiProviderId]: previous, ...others } = store.get("aiProviders");
		const keeps = Object.keys(limits).length > 0;
		if (!previous && !keeps) return;
		store.set({ aiProviders: keeps ? { ...others, [aiProviderId]: { ...limits } } : others });
	};
	return {
		get: (aiProviderId, modelId) => store.get("aiProviders")[aiProviderId]?.[modelId],
		record: (aiProviderId, limits) =>
			replace(aiProviderId, { ...store.get("aiProviders")[aiProviderId], ...limits }),
		replace,
	};
}
