import type { LocalModel, ModelLaunchRecipe } from "../../contracts";
import {
	hasLlamaFlagOverride,
	isAppManagedLlamaFlag,
	isSingleLineLlamaFlagValue,
	llamaFlagAliases,
} from "../../shared/settings/model-settings";
import { LLAMA_API_KEY_ENV, LOCAL_PROVIDER_NAME } from "./kilo-constants";

function available(models: readonly LocalModel[]): LocalModel[] {
	return models.filter((model) => model.available);
}

/** A model's launch recipe, if a `launch-recipe` contribution has one. */
export type LaunchRecipeLookup = (model: LocalModel) => ModelLaunchRecipe | null;

const CONTEXT_FLAGS = llamaFlagAliases("contextLength");

/**
 * The recipe's flags under the person's: app-managed and multi-line flags are
 * dropped, and a context size the person set (as a setting or a flag)
 * replaces the recipe's.
 */
function launchFlags(model: LocalModel, recipe: ModelLaunchRecipe | null): Record<string, string> {
	const ownEntries = Object.entries(model.settings?.llamaFlags ?? {}).filter(
		([key, value]) => !isAppManagedLlamaFlag(key) && isSingleLineLlamaFlagValue(value),
	);
	const ownContext =
		model.settings?.contextLength !== undefined ||
		hasLlamaFlagOverride(model.settings, "contextLength");
	const recipeEntries = Object.entries(recipe?.llamaFlags ?? {}).filter(
		([key, value]) =>
			!isAppManagedLlamaFlag(key) &&
			isSingleLineLlamaFlagValue(value) &&
			!(ownContext && CONTEXT_FLAGS.includes(key)),
	);
	return Object.fromEntries([...recipeEntries, ...ownEntries]);
}

/**
 * The context, in tokens, llama-server launches `model` with: a context flag
 * when one is set, else the person's setting, else the recipe's. Undefined
 * when none is, or the flag is 0: llama-server then uses the model's own
 * training context (`ggufContextLength`).
 */
export function launchContextLength(
	model: LocalModel,
	recipe: ModelLaunchRecipe | null,
): number | undefined {
	const flags = launchFlags(model, recipe);
	const flag = CONTEXT_FLAGS.map((key) => flags[key]).find((value) => value !== undefined);
	if (flag !== undefined) {
		const tokens = Number(flag);
		return Number.isFinite(tokens) && tokens > 0 ? tokens : undefined;
	}
	return model.settings?.contextLength ?? recipe?.contextLength;
}

const PARALLEL_FLAGS = ["np", "parallel"];
const UNIFIED_KV_FLAGS = ["kvu", "kv-unified"];

/**
 * The most context assumed for a model whose context nobody set. llama-server
 * may shrink an unset context to fit memory (`--fit`), and older builds run
 * 4096, so the model's training context is only an upper bound; until the
 * router reports the context it actually loaded, budgets assume no more than
 * this.
 */
export const UNSET_CONTEXT_ASSUMPTION_TOKENS = 8192;

function positiveFlag(flags: Readonly<Record<string, string>>, keys: readonly string[]) {
	const value = keys.map((key) => flags[key]).find((candidate) => candidate !== undefined);
	const tokens = Number(value);
	return value !== undefined && Number.isFinite(tokens) && tokens > 0 ? tokens : undefined;
}

function isOn(flags: Readonly<Record<string, string>>, keys: readonly string[]) {
	return keys.some((key) => key in flags && !["0", "false", "off"].includes(flags[key]!));
}

/**
 * The context one request to `model` gets, in tokens: the model's own context
 * (`launchContextLength`), else a context flag in the server's flags, else its
 * training context (`readTrained`, read only then) capped at
 * `UNSET_CONTEXT_ASSUMPTION_TOKENS`; divided across parallel slots when the
 * KV cache isn't unified, as llama-server does. Undefined when nothing says.
 */
export async function requestContextLength(
	model: LocalModel,
	recipe: ModelLaunchRecipe | null,
	serverFlags: Readonly<Record<string, string>>,
	readTrained: () => Promise<number | undefined>,
): Promise<number | undefined> {
	const flags = launchFlags(model, recipe);
	const configured = launchContextLength(model, recipe) ?? positiveFlag(serverFlags, CONTEXT_FLAGS);
	const trained = configured === undefined ? await readTrained() : undefined;
	const total =
		configured ?? (trained ? Math.min(trained, UNSET_CONTEXT_ASSUMPTION_TOKENS) : undefined);
	if (total === undefined) return undefined;
	const slots =
		positiveFlag(flags, PARALLEL_FLAGS) ?? positiveFlag(serverFlags, PARALLEL_FLAGS) ?? 1;
	const unified = isOn(flags, UNIFIED_KV_FLAGS) || isOn(serverFlags, UNIFIED_KV_FLAGS);
	return unified || slots <= 1 ? total : Math.floor(total / slots);
}

function renderPresetSection(model: LocalModel, recipe: ModelLaunchRecipe | null): string {
	const lines = [`[${model.id}]`, `model = ${model.path}`];
	const flags = launchFlags(model, recipe);
	const contextLength = model.settings?.contextLength ?? recipe?.contextLength;
	if (contextLength !== undefined && !CONTEXT_FLAGS.some((flag) => flags[flag] !== undefined)) {
		lines.push(`ctx-size = ${String(contextLength)}`);
	}
	for (const key of Object.keys(flags).toSorted()) {
		lines.push(`${key} = ${flags[key]}`);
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

export function createProviderEntry(
	models: readonly LocalModel[],
	baseURL: string,
): Readonly<Record<string, unknown>> {
	return {
		npm: "@ai-sdk/openai-compatible",
		name: LOCAL_PROVIDER_NAME,
		options: {
			baseURL,
			headers: { Authorization: `Bearer {env:${LLAMA_API_KEY_ENV}}` },
		},
		models: Object.fromEntries(
			available(models).map((model) => [
				model.id,
				{
					name: model.name,
					modalities: { input: ["text"], output: ["text"] },
				},
			]),
		),
	};
}
