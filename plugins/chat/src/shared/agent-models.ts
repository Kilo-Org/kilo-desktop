import {
	KILO_AI_PROVIDER_ID,
	modelKey,
	type ModelInfo,
	type ModelRef,
	type ModelPreferencesState,
	type ModelsState,
} from "@kilo-desktop/plugin-core/contracts";

import type { ResolvedAgentModel } from "../contracts";

/** The models that can be used, and what the person prefers among them. */
export type ModelChoices = ModelsState & { readonly preferences: ModelPreferencesState };

/** Undefined until kilo.core has both. */
export function modelChoices(
	models: ModelsState | null | undefined,
	preferences: ModelPreferencesState | null | undefined,
): ModelChoices | undefined {
	return models && preferences ? { ...models, preferences } : undefined;
}

const SUGGESTION_LIMIT = 5;

function compact(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function tokenize(value: string): string[] {
	return value
		.toLowerCase()
		.replace(/([a-z])([0-9])/g, "$1 $2")
		.replace(/([0-9])([a-z])/g, "$1 $2")
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

function isConnected(state: ModelChoices, info: ModelInfo): boolean {
	return state.aiProviders[info.aiProviderId]?.connected !== false;
}

function connectedModels(state: ModelChoices): ModelInfo[] {
	return Object.values(state.models).filter((info) => isConnected(state, info));
}

function matchesProvider(state: ModelChoices, info: ModelInfo, providerQuery: string): boolean {
	const needle = providerQuery.trim().toLowerCase();
	const compactNeedle = compact(providerQuery);
	const providerId = info.aiProviderId.toLowerCase();
	const providerName = state.aiProviders[info.aiProviderId]?.name.toLowerCase() ?? "";
	return (
		providerId === needle ||
		providerName === needle ||
		(compactNeedle.length > 0 &&
			(compact(providerId) === compactNeedle || compact(providerName) === compactNeedle))
	);
}

/**
 * Lower score is a stronger match; `null` means no match.
 * Exact `<aiProviderId>/<modelId>` > exact `modelId` > exact `name` >
 * compact exact > prefix > substring > order-independent token match.
 */
function matchRank(info: ModelInfo, query: string): number | null {
	const trimmed = query.trim().toLowerCase();
	if (!trimmed) return 0;
	const fullKey = modelKey(info).toLowerCase();
	const modelId = info.modelId.toLowerCase();
	const name = info.name.toLowerCase();
	if (fullKey === trimmed) return 0;
	if (modelId === trimmed) return 1;
	if (name === trimmed) return 2;

	const compactQuery = compact(trimmed);
	const compactKey = compact(fullKey);
	const compactModelId = compact(modelId);
	const compactName = compact(name);
	if (
		compactQuery.length > 0 &&
		(compactKey === compactQuery || compactModelId === compactQuery || compactName === compactQuery)
	) {
		return 3;
	}
	if (
		name.startsWith(trimmed) ||
		modelId.startsWith(trimmed) ||
		fullKey.startsWith(trimmed) ||
		(compactQuery.length > 0 &&
			(compactName.startsWith(compactQuery) || compactModelId.startsWith(compactQuery)))
	) {
		return 4;
	}
	if (
		name.includes(trimmed) ||
		modelId.includes(trimmed) ||
		fullKey.includes(trimmed) ||
		(compactQuery.length > 0 &&
			(compactName.includes(compactQuery) ||
				compactModelId.includes(compactQuery) ||
				compactKey.includes(compactQuery)))
	) {
		return 5;
	}

	const tokens = tokenize(trimmed);
	if (tokens.length === 0) return null;
	const compactHaystack = `${compactKey}${compactName}`;
	return tokens.every((token) => compactHaystack.includes(token)) ? 6 : null;
}

function preferenceSets(state: ModelChoices, agent?: string) {
	const preferred = state.preferences.preferred;
	const byAgent = agent ? state.preferences.byAgent[agent] : undefined;
	const preferredKey = preferred ? modelKey(preferred) : undefined;
	const byAgentKey = byAgent ? modelKey(byAgent) : undefined;
	const preferredProvider = preferred?.aiProviderId ?? byAgent?.aiProviderId;
	const favorites = new Set(state.preferences.favorites.map(modelKey));
	const recentIndex = new Map(state.preferences.recent.map((ref, index) => [modelKey(ref), index]));
	return { preferredKey, byAgentKey, preferredProvider, favorites, recentIndex };
}

function compareModels(
	left: { readonly info: ModelInfo; readonly rank: number },
	right: { readonly info: ModelInfo; readonly rank: number },
	prefs: ReturnType<typeof preferenceSets>,
): number {
	if (left.rank !== right.rank) return left.rank - right.rank;
	const leftKey = modelKey(left.info);
	const rightKey = modelKey(right.info);

	const leftPriority = modelPriority(leftKey, left.info, prefs);
	const rightPriority = modelPriority(rightKey, right.info, prefs);
	if (leftPriority !== rightPriority) return leftPriority - rightPriority;

	const leftRecommended = left.info.recommendedIndex ?? Number.POSITIVE_INFINITY;
	const rightRecommended = right.info.recommendedIndex ?? Number.POSITIVE_INFINITY;
	if (leftRecommended !== rightRecommended) return leftRecommended - rightRecommended;

	const nameCmp = left.info.name.localeCompare(right.info.name);
	return nameCmp !== 0 ? nameCmp : leftKey.localeCompare(rightKey);
}

function modelPriority(
	key: string,
	info: ModelInfo,
	prefs: ReturnType<typeof preferenceSets>,
): number {
	if (key === prefs.preferredKey) return 0;
	if (key === prefs.byAgentKey) return 1;
	if (prefs.favorites.has(key)) return 2;
	const recent = prefs.recentIndex.get(key);
	if (recent !== undefined) return 10 + recent;
	if (prefs.preferredProvider && info.aiProviderId === prefs.preferredProvider) return 30;
	if (info.aiProviderId === KILO_AI_PROVIDER_ID) return 40;
	return 50;
}

function rememberedVariantFor(
	state: ModelChoices,
	info: ModelInfo,
	agent?: string,
): string | undefined {
	const key = modelKey(info);
	const isPreferred =
		state.preferences.preferred !== undefined && modelKey(state.preferences.preferred) === key;
	const rawVariant = isPreferred
		? state.preferences.preferred?.variant || undefined
		: agent
			? state.preferences.variants[`${agent}/${key}`] || undefined
			: undefined;
	return rawVariant && info.variants.includes(rawVariant) ? rawVariant : undefined;
}

function matchVariant(info: ModelInfo, requested: string): string {
	const needle = requested.trim().toLowerCase();
	const matched = info.variants.find((variant) => variant.toLowerCase() === needle);
	if (matched) return matched;
	if (info.variants.length > 0) {
		throw new Error(
			`Model "${info.name}" (${modelKey(info)}) does not support reasoning effort "${requested}". Available variants: ${info.variants.join(", ")}.`,
		);
	}
	throw new Error(
		`Model "${info.name}" (${modelKey(info)}) does not support reasoning effort variants.`,
	);
}

/**
 * Resolves the user's preferred available model for a newly started peer chat,
 * matching `usePersistedModelSelection`'s precedence (`preferred` -> `byAgent[agent]`)
 * with fall-through when an entry is missing or disconnected.
 */
export function preferredModelFor(
	state: ModelChoices | undefined,
	agent?: string,
): ResolvedAgentModel | undefined {
	if (!state?.ready || state.followingAccount) return undefined;
	const candidates: ModelRef[] = [];
	if (state.preferences.preferred) candidates.push(state.preferences.preferred);
	if (agent && state.preferences.byAgent[agent]) {
		candidates.push(state.preferences.byAgent[agent]);
	}
	for (const candidate of candidates) {
		const info = state.models[modelKey(candidate)];
		if (!info || !isConnected(state, info)) continue;
		const variant = rememberedVariantFor(state, info, agent);
		return {
			aiProviderId: info.aiProviderId,
			modelId: info.modelId,
			name: info.name,
			...(variant ? { variant } : {}),
		};
	}
	return undefined;
}

function rankMatchingModels(
	state: ModelChoices,
	options: {
		readonly query?: string | undefined;
		readonly provider?: string | undefined;
		readonly agent?: string | undefined;
	},
): { readonly info: ModelInfo; readonly rank: number }[] {
	const prefs = preferenceSets(state, options.agent);
	const query = options.query?.trim();
	const provider = options.provider?.trim();
	const ranked: { readonly info: ModelInfo; readonly rank: number }[] = [];

	for (const info of connectedModels(state)) {
		if (provider && !matchesProvider(state, info, provider)) continue;
		const rank = query ? matchRank(info, query) : 0;
		if (rank === null) continue;
		ranked.push({ info, rank });
	}
	ranked.sort((left, right) => compareModels(left, right, prefs));
	return ranked;
}

export interface ModelChoiceRequest {
	readonly model?: string | undefined;
	readonly provider?: string | undefined;
	readonly variant?: string | undefined;
	readonly agent?: string | undefined;
}

/**
 * Resolves an informal or explicit model choice requested in `start_agent`
 * against `kilo.core/models` and `kilo.core/model-preferences`. Shared by main-process execution and the approval
 * card preview so both always agree on the model, provider, and reasoning effort.
 */
export function resolveAgentModel(
	state: ModelChoices | undefined,
	request: ModelChoiceRequest,
): ResolvedAgentModel | undefined {
	const modelQuery = request.model?.trim() || undefined;
	const providerQuery = request.provider?.trim() || undefined;
	const variantQuery = request.variant?.trim() || undefined;

	if (!modelQuery && !providerQuery && !variantQuery) {
		return preferredModelFor(state, request.agent);
	}
	if (!state?.ready || state.followingAccount) {
		throw new Error(
			"Available models are still loading. Try again once the model catalog is ready.",
		);
	}

	// Variant-only override applies to the user's preferred or configured model.
	if (!modelQuery && !providerQuery && variantQuery) {
		const fallback = preferredModelFor(state, request.agent) ?? configuredFallback(state);
		if (!fallback) {
			throw new Error(
				"No default model is configured to apply that reasoning effort. Specify a model name or ID.",
			);
		}
		const info = state.models[modelKey(fallback)]!;
		return {
			aiProviderId: info.aiProviderId,
			modelId: info.modelId,
			name: info.name,
			variant: matchVariant(info, variantQuery),
		};
	}

	// Provider-only override picks that provider's default or top connected model.
	if (!modelQuery && providerQuery) {
		const candidates = rankMatchingModels(state, { provider: providerQuery, agent: request.agent });
		if (candidates.length === 0) {
			const connected = Object.values(state.aiProviders)
				.filter((provider) => provider.connected)
				.map((provider) => provider.id);
			const hint = connected.length > 0 ? ` Connected providers: ${connected.join(", ")}.` : "";
			throw new Error(`No available models found for provider "${providerQuery}".${hint}`);
		}
		const providerId = candidates[0]!.info.aiProviderId;
		const defaultId = state.defaults[providerId];
		const chosen =
			(defaultId
				? candidates.find((candidate) => candidate.info.modelId === defaultId)?.info
				: undefined) ?? candidates[0]!.info;
		const variant = variantQuery
			? matchVariant(chosen, variantQuery)
			: rememberedVariantFor(state, chosen, request.agent);
		return {
			aiProviderId: chosen.aiProviderId,
			modelId: chosen.modelId,
			name: chosen.name,
			...(variant ? { variant } : {}),
		};
	}

	const chosen = findRequestedModel(state, modelQuery!, providerQuery, request.agent);
	const variant = variantQuery
		? matchVariant(chosen, variantQuery)
		: rememberedVariantFor(state, chosen, request.agent);
	return {
		aiProviderId: chosen.aiProviderId,
		modelId: chosen.modelId,
		name: chosen.name,
		...(variant ? { variant } : {}),
	};
}

function configuredFallback(state: ModelChoices): ResolvedAgentModel | undefined {
	const configured = state.configuredModel;
	if (!configured) return undefined;
	const info = state.models[modelKey(configured)];
	if (!info || !isConnected(state, info)) return undefined;
	return { aiProviderId: info.aiProviderId, modelId: info.modelId, name: info.name };
}

function findRequestedModel(
	state: ModelChoices,
	modelQuery: string,
	providerQuery: string | undefined,
	agent: string | undefined,
): ModelInfo {
	const candidates = rankMatchingModels(state, {
		query: modelQuery,
		...(providerQuery ? { provider: providerQuery } : {}),
		...(agent ? { agent } : {}),
	});
	if (candidates.length > 0) return candidates[0]!.info;

	// When a provider filter ruled out matches, surface where the model IS offered.
	if (providerQuery) {
		const elsewhere = rankMatchingModels(state, {
			query: modelQuery,
			...(agent ? { agent } : {}),
		}).slice(0, SUGGESTION_LIMIT);
		if (elsewhere.length > 0) {
			const list = elsewhere.map(({ info }) => `${modelKey(info)} (${info.name})`).join(", ");
			throw new Error(
				`No available model matched "${modelQuery}" for provider "${providerQuery}". Matching models on other providers: ${list}.`,
			);
		}
		throw new Error(`No available model matched "${modelQuery}" for provider "${providerQuery}".`);
	}

	const sample = rankMatchingModels(state, { ...(agent ? { agent } : {}) })
		.slice(0, SUGGESTION_LIMIT)
		.map(({ info }) => `${modelKey(info)} (${info.name})`)
		.join(", ");
	const hint = sample ? ` Available examples: ${sample}.` : "";
	throw new Error(`No available model matched "${modelQuery}".${hint}`);
}
