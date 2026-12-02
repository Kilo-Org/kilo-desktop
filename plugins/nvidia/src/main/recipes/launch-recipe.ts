import type { ModelLaunchRecipe } from "@kilo-desktop/plugin-local-inference/contracts";

import type { Recipe } from "./recipe-catalog";
import { parseServeCommand } from "./serve-command";

/** Flags that name where the model comes from or where the server listens: the app owns these. */
const SOURCE_FLAGS = new Set([
	"api-key",
	"host",
	"port",
	"model",
	"model-url",
	"hf-repo",
	"hf-file",
	"hf-repo-draft",
	"hf-file-draft",
	"hf-token",
	"mmproj",
	"mmproj-url",
	"model-draft",
	"spec-draft-model",
	"alias",
	"models-preset",
	"models-dir",
	"models-max",
]);

const SAMPLING_FLAGS = {
	temp: "temperature",
	temperature: "temperature",
	"top-p": "topP",
	"top-k": "topK",
	"min-p": "minP",
	"repeat-penalty": "repeatPenalty",
	"presence-penalty": "presencePenalty",
} as const;

const CONTEXT_FLAGS = new Set(["ctx-size", "ctx", "c"]);
const FLAG_NAME = /^[a-z][a-z0-9-]*$/;

/** Downloaded files a recipe's flags point llama.cpp at. */
export interface RecipeLocalFiles {
	readonly draft?: string | undefined;
	readonly mmproj?: string | undefined;
}

type Sampling = NonNullable<ModelLaunchRecipe["sampling"]>;

function samplingValue(key: keyof Sampling, value: string): number | undefined {
	const number = Number(value);
	if (!Number.isFinite(number)) return undefined;
	return key === "topK" ? Math.round(number) : number;
}

/**
 * A recipe's llama-server command as a `launch-recipe`: its tuning flags for
 * the preset, its context size and its sampling. The model, draft and
 * projector it downloads from Hugging Face are the local files instead; a
 * recipe that wants a draft model it has no file for runs without
 * speculative decoding rather than failing to start.
 */
export function buildLaunchRecipe(
	recipe: Recipe,
	title: string,
	files: RecipeLocalFiles,
): ModelLaunchRecipe & { readonly llamaFlags: Record<string, string> } {
	const flags = parseServeCommand(recipe.serve.command);
	const wantsDraft = flags.some(
		(flag) =>
			flag.name === "spec-draft-model" ||
			flag.name === "hf-repo-draft" ||
			flag.name === "model-draft",
	);
	const llamaFlags: Record<string, string> = {};
	const sampling: Sampling = {};
	let contextLength: number | undefined;
	for (const { name, value } of flags) {
		if (SOURCE_FLAGS.has(name) || !FLAG_NAME.test(name)) continue;
		if (name in SAMPLING_FLAGS) {
			const key = SAMPLING_FLAGS[name as keyof typeof SAMPLING_FLAGS];
			const parsed = samplingValue(key, value);
			if (parsed !== undefined) sampling[key] = parsed;
			continue;
		}
		if (CONTEXT_FLAGS.has(name)) {
			const parsed = Number.parseInt(value, 10);
			if (Number.isFinite(parsed) && parsed >= 256) contextLength = parsed;
			continue;
		}
		if (name.startsWith("spec-") && wantsDraft && !files.draft) continue;
		if (name === "no-mmproj" && files.mmproj) continue;
		llamaFlags[name] = value;
	}
	if (files.draft && wantsDraft) llamaFlags["spec-draft-model"] = files.draft;
	if (files.mmproj) {
		llamaFlags["mmproj"] = files.mmproj;
		delete llamaFlags["no-mmproj"];
	}
	return {
		title,
		llamaFlags,
		...(contextLength === undefined ? {} : { contextLength }),
		...(Object.keys(sampling).length > 0 ? { sampling } : {}),
	};
}
