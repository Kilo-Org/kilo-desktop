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

/** A machine-sized default context length when neither the person nor a recipe sets one. */
export type DefaultContextLookup = (model: LocalModel) => number | undefined;

const CONTEXT_FLAGS = llamaFlagAliases("contextLength");

/**
 * The recipe's flags under the person's: app-managed and multi-line flags are
 * dropped, and a context size the person set (as a setting or a flag)
 * replaces the recipe's.
 */
export function launchFlags(
	model: LocalModel,
	recipe: ModelLaunchRecipe | null,
): Record<string, string> {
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
 * Whether either the person's settings or the launch recipe already specifies a context length
 * (either via `contextLength` or via a valid single-line context flag).
 */
export function hasExplicitContextLength(
	model: LocalModel,
	recipe: ModelLaunchRecipe | null,
): boolean {
	if (model.settings?.contextLength !== undefined || recipe?.contextLength !== undefined) {
		return true;
	}
	const flags = launchFlags(model, recipe);
	return CONTEXT_FLAGS.some((flag) => flags[flag] !== undefined);
}

function renderPresetSection(
	model: LocalModel,
	recipe: ModelLaunchRecipe | null,
	defaultContextLength: number | undefined,
): string {
	const lines = [`[${model.id}]`, `model = ${model.path}`];
	const flags = launchFlags(model, recipe);
	const contextLength =
		model.settings?.contextLength ?? recipe?.contextLength ?? defaultContextLength;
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
	defaultContextFor: DefaultContextLookup = () => undefined,
): string {
	return available(models)
		.map((model) => renderPresetSection(model, recipeFor(model), defaultContextFor(model)))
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
