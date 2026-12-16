import type { LocalModel, ModelLaunchRecipe } from "../../contracts";
import { effectiveLaunchFlags, resolveContextLimits } from "../../shared/settings/context-limits";
import { llamaFlagAliases } from "../../shared/settings/model-settings";
import { LLAMA_API_KEY_ENV, LOCAL_PROVIDER_NAME } from "./kilo-constants";

function available(models: readonly LocalModel[]): LocalModel[] {
	return models.filter((model) => model.available);
}

/** A model's launch recipe, if a `launch-recipe` contribution has one. */
export type LaunchRecipeLookup = (model: LocalModel) => ModelLaunchRecipe | null;

const CONTEXT_FLAGS = new Set(llamaFlagAliases("contextLength"));

const PARALLEL_FLAGS = ["np", "parallel"];
const UNIFIED_KV_FLAGS = ["kvu", "kv-unified"];

function positiveFlag(flags: Readonly<Record<string, string>>, keys: readonly string[]) {
	const value = keys.map((key) => flags[key]).find((candidate) => candidate !== undefined);
	const tokens = Number(value);
	return value !== undefined && Number.isFinite(tokens) && tokens > 0 ? tokens : undefined;
}

/** Whether `flags` turn a switch on or off; undefined when they don't name it. */
function switchFlag(
	flags: Readonly<Record<string, string>>,
	keys: readonly string[],
): boolean | undefined {
	const key = keys.find((candidate) => candidate in flags);
	return key === undefined ? undefined : !["0", "false", "off"].includes(flags[key]!);
}

/**
 * The context one request to `model` gets, in tokens: the context its preset
 * runs it with (`resolveContextLimits`), divided across parallel slots when
 * the KV cache isn't unified, as llama-server does. The model's own flags
 * win over the server's, for the slots and the unified KV cache alike.
 */
export function requestContextLength(
	model: LocalModel,
	recipe: ModelLaunchRecipe | null,
	serverFlags: Readonly<Record<string, string>>,
): number {
	const total = resolveContextLimits(model, recipe).contextLength;
	const flags = effectiveLaunchFlags(model, recipe);
	const slots =
		positiveFlag(flags, PARALLEL_FLAGS) ?? positiveFlag(serverFlags, PARALLEL_FLAGS) ?? 1;
	const unified =
		switchFlag(flags, UNIFIED_KV_FLAGS) ?? switchFlag(serverFlags, UNIFIED_KV_FLAGS) ?? false;
	return unified || slots <= 1 ? total : Math.floor(total / slots);
}

/**
 * One preset section: the recipe's flags under the person's, and always the
 * context size Kilo is told. A raw context flag is replaced by that resolved
 * value rather than passed on, so llama.cpp never runs a context (clamped,
 * auto-sized, or picked from two aliases) other than the `limit` Kilo compacts against.
 */
function renderPresetSection(model: LocalModel, recipe: ModelLaunchRecipe | null): string {
	const lines = [
		`[${model.id}]`,
		`model = ${model.path}`,
		`ctx-size = ${String(resolveContextLimits(model, recipe).contextLength)}`,
	];
	const flags = effectiveLaunchFlags(model, recipe);
	for (const key of Object.keys(flags).toSorted()) {
		if (!CONTEXT_FLAGS.has(key)) lines.push(`${key} = ${flags[key]}`);
	}
	return `${lines.join("\n")}\n`;
}

export function renderModelPreset(
	models: readonly LocalModel[],
	recipeFor: LaunchRecipeLookup = () => null,
): string {
	return available(models)
		.map((model) => renderPresetSection(model, recipeFor(model)))
		.join("\n");
}

/**
 * Kilo's provider entry. Every model carries `limit` so Kilo's overflow
 * checks run: without it Kilo sees a context of 0 and only compacts after
 * llama.cpp refuses a request. `output` is always explicit, or Kilo would
 * reserve its 32K default and a small model would compact on every step.
 *
 * A model whose Kilo prompt and tools the proxy replaces (`includeKiloContext`
 * off) is the exception: Kilo measures the prompt and tools it builds, which
 * alone can pass the threshold of a small context, and compacting cannot
 * shrink them, so every turn would end "Compaction exhausted". Its context
 * is 0, so Kilo compacts only when llama.cpp reports the overflow.
 */
function hidesContextFromKilo(model: LocalModel): boolean {
	return model.settings?.includeKiloContext === false;
}

/**
 * The context llama.cpp runs each model with, for the models whose entry
 * hides it from Kilo, so kilo.core can still show it (`contextWindows`).
 */
export function hiddenContextWindows(
	models: readonly LocalModel[],
	recipeFor: LaunchRecipeLookup = () => null,
): Record<string, number> {
	return Object.fromEntries(
		available(models)
			.filter(hidesContextFromKilo)
			.map((model) => [model.id, resolveContextLimits(model, recipeFor(model)).contextLength]),
	);
}

export function createProviderEntry(
	models: readonly LocalModel[],
	baseURL: string,
	recipeFor: LaunchRecipeLookup = () => null,
): Readonly<Record<string, unknown>> {
	return {
		npm: "@ai-sdk/openai-compatible",
		name: LOCAL_PROVIDER_NAME,
		options: {
			baseURL,
			headers: { Authorization: `Bearer {env:${LLAMA_API_KEY_ENV}}` },
		},
		models: Object.fromEntries(
			available(models).map((model) => {
				const limits = resolveContextLimits(model, recipeFor(model));
				const promptReplaced = hidesContextFromKilo(model);
				return [
					model.id,
					{
						name: model.name,
						modalities: { input: ["text"], output: ["text"] },
						limit: {
							context: promptReplaced ? 0 : limits.contextLength,
							output: limits.maxOutputTokens,
						},
					},
				];
			}),
		),
	};
}
