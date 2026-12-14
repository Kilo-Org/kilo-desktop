import {
	hasLlamaFlagOverride,
	isAppManagedLlamaFlag,
	isSingleLineLlamaFlagValue,
	LLAMA_OVERRIDABLE_MODEL_SETTINGS,
	llamaFlagAliases,
	MAX_MODEL_CONTEXT_LENGTH,
	MIN_MODEL_CONTEXT_LENGTH,
	type LlamaOverridableModelSetting,
	type LocalModelSettings,
} from "./model-settings";

/** The context size Desktop runs a local model with when nothing else sets one. */
export const DEFAULT_LOCAL_CONTEXT_LENGTH = 32_768;

/** Share of the context reserved for the reply when no response limit is set. */
const OUTPUT_RESERVE_RATIO = 0.2;

export interface ContextLimitsModel {
	readonly settings?: LocalModelSettings | undefined;
	/** The model's trained maximum (catalog `contextWindowSize`), when known. */
	readonly maxContextLength?: number | undefined;
}

export interface ContextLimitsRecipe {
	readonly contextLength?: number | undefined;
	readonly llamaFlags?: Readonly<Record<string, string>> | undefined;
}

export type ContextLengthSource = "settings" | "recipe" | "flag" | "default";

export interface ContextLimits {
	readonly contextLength: number;
	readonly maxOutputTokens: number;
	readonly source: ContextLengthSource;
}

/** The first alias of `setting` present in `flags` (the order `flagValueFor` reads), as an entry. */
function firstAlias(
	flags: Readonly<Record<string, string>>,
	setting: LlamaOverridableModelSetting,
): [string, string] | undefined {
	const alias = llamaFlagAliases(setting).find((flag) => flags[flag] !== undefined);
	return alias === undefined ? undefined : [alias, flags[alias]!];
}

/**
 * The llama.cpp flags a model runs with: the recipe's under the person's,
 * app-managed and multi-line flags dropped. Each overridable setting keeps one
 * alias, so the preset and the limits read the same value: the person's over
 * the recipe's, and within one layer the first alias `flagValueFor` reads. A
 * recipe context flag is also dropped when the person set a context length.
 */
export function effectiveLaunchFlags(
	model: ContextLimitsModel,
	recipe: ContextLimitsRecipe | null,
): Record<string, string> {
	const usable = ([key, value]: [string, string]) =>
		!isAppManagedLlamaFlag(key) && isSingleLineLlamaFlagValue(value);
	const own = Object.fromEntries(Object.entries(model.settings?.llamaFlags ?? {}).filter(usable));
	const recipeFlags = Object.fromEntries(Object.entries(recipe?.llamaFlags ?? {}).filter(usable));
	const flags: Record<string, string> = { ...recipeFlags, ...own };
	for (const setting of LLAMA_OVERRIDABLE_MODEL_SETTINGS) {
		for (const alias of llamaFlagAliases(setting)) delete flags[alias];
		const ownSetting = setting === "contextLength" && model.settings?.contextLength !== undefined;
		const chosen =
			firstAlias(own, setting) ?? (ownSetting ? undefined : firstAlias(recipeFlags, setting));
		if (chosen) flags[chosen[0]] = chosen[1];
	}
	return flags;
}

/** The value of the first flag naming `setting`, when present. */
export function flagValueFor(
	flags: Readonly<Record<string, string>>,
	setting: LlamaOverridableModelSetting,
): string | undefined {
	for (const flag of llamaFlagAliases(setting)) {
		if (flags[flag] !== undefined) return flags[flag];
	}
	return undefined;
}

function positiveInteger(value: string | undefined): number | undefined {
	if (value === undefined || !/^\s*\d+\s*$/.test(value)) return undefined;
	const parsed = Number.parseInt(value, 10);
	return parsed > 0 ? parsed : undefined;
}

const clampContext = (value: number) =>
	Math.min(MAX_MODEL_CONTEXT_LENGTH, Math.max(MIN_MODEL_CONTEXT_LENGTH, value));

function defaultContextLength(maxContextLength: number | undefined): number {
	return maxContextLength && maxContextLength > 0
		? Math.min(DEFAULT_LOCAL_CONTEXT_LENGTH, maxContextLength)
		: DEFAULT_LOCAL_CONTEXT_LENGTH;
}

function resolveContextLength(
	model: ContextLimitsModel,
	recipe: ContextLimitsRecipe | null,
	flags: Readonly<Record<string, string>>,
): { contextLength: number; source: ContextLengthSource } {
	const flag = flagValueFor(flags, "contextLength");
	if (flag !== undefined) {
		// `0` (or anything unparsable) asks for the trained maximum; pinned here, as
		// llama.cpp's own sizing can't be known when the catalog doesn't name it.
		return {
			contextLength:
				positiveInteger(flag) ?? model.maxContextLength ?? DEFAULT_LOCAL_CONTEXT_LENGTH,
			source: "flag",
		};
	}
	if (model.settings?.contextLength !== undefined) {
		return { contextLength: model.settings.contextLength, source: "settings" };
	}
	if (recipe?.contextLength !== undefined) {
		return { contextLength: recipe.contextLength, source: "recipe" };
	}
	return { contextLength: defaultContextLength(model.maxContextLength), source: "default" };
}

/**
 * The one context size a local model runs with, written both to llama.cpp's
 * preset (`ctx-size`) and to Kilo's provider `limit`, so Kilo compacts before
 * llama.cpp refuses a request. A raw context flag wins, clamped, with `0` or an
 * unparsable value resolved to the model's maximum, else 32K; the preset writes
 * this value in its place. Otherwise the person's setting, the recipe's, then
 * 32K capped by the model's maximum. A value the person set above the maximum is kept.
 *
 * The output reserve is the response limit generation follows (the person's own
 * predict flag, which makes the proxy drop `max_tokens`; else the setting, which
 * the proxy sends as `max_tokens`; else a recipe's predict flag), else 20% of the
 * context, so Kilo's after-step check fires at about 80%.
 */
export function resolveContextLimits(
	model: ContextLimitsModel,
	recipe: ContextLimitsRecipe | null,
): ContextLimits {
	const flags = effectiveLaunchFlags(model, recipe);
	const resolved = resolveContextLength(model, recipe, flags);
	const contextLength = clampContext(resolved.contextLength);
	const responseLimit = hasLlamaFlagOverride(model.settings, "maxResponseTokens")
		? positiveInteger(flagValueFor(model.settings?.llamaFlags ?? {}, "maxResponseTokens"))
		: (model.settings?.maxResponseTokens ??
			positiveInteger(flagValueFor(flags, "maxResponseTokens")));
	const maxOutputTokens = Math.min(
		contextLength,
		responseLimit ?? Math.floor(contextLength * OUTPUT_RESERVE_RATIO),
	);
	return { contextLength, maxOutputTokens, source: resolved.source };
}
