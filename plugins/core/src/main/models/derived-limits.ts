import type { PluginStorage } from "@kilo-desktop/kernel";

/**
 * The limits of custom AI providers' models that nobody typed, in kilo.core's
 * kv: contexts read from their server (`models-detected-context`) and outputs
 * Kilo reserved for the reply (`models-reserved-output`). Kilo's config has no
 * place to say where a limit came from: a saved limit equal to the one kept
 * here is Kilo's to change, and any other was set by a person and is theirs.
 * Without a record a limit counts as a person's, so none of theirs is lost.
 */
export interface DerivedLimits {
	readonly contexts: ModelLimits;
	readonly outputs: ModelLimits;
}

export interface ModelLimits {
	get(aiProviderId: string, modelId: string): number | undefined;
	/** Adds to what is kept for the provider. */
	record(aiProviderId: string, limits: Readonly<Record<string, number>>): void;
	/** Keeps only these for the provider; none forgets it. */
	replace(aiProviderId: string, limits: Readonly<Record<string, number>>): void;
}

interface PersistedLimits extends Record<string, unknown> {
	aiProviders: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export function openDerivedLimits(storage: PluginStorage): DerivedLimits {
	return {
		contexts: openModelLimits(storage, "models-detected-context"),
		outputs: openModelLimits(storage, "models-reserved-output"),
	};
}

function openModelLimits(storage: PluginStorage, namespace: string): ModelLimits {
	const store = storage.kv<PersistedLimits>({ namespace, defaults: { aiProviders: {} } });
	// One read per namespace, then lookups in memory: electron-store reads
	// synchronously on the main thread, and a sync pass looks up every model.
	let providers = store.get("aiProviders") ?? {};
	const replace: ModelLimits["replace"] = (aiProviderId, limits) => {
		const { [aiProviderId]: previous, ...others } = providers;
		const keeps = Object.keys(limits).length > 0;
		if (!previous && !keeps) return;
		const next = keeps ? { ...others, [aiProviderId]: { ...limits } } : others;
		// Persist first: a failed write must not leave the cache ahead of disk.
		store.set({ aiProviders: next });
		providers = next;
	};
	return {
		get: (aiProviderId, modelId) => providers[aiProviderId]?.[modelId],
		record: (aiProviderId, limits) =>
			replace(aiProviderId, { ...providers[aiProviderId], ...limits }),
		replace,
	};
}
