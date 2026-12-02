import { describe, expect, it } from "vitest";

import catalogJson from "../../test/fixtures/catalog.json";
import { buildLaunchRecipe } from "./launch-recipe";
import { parseRecipeCatalog, recipesById } from "./recipe-catalog";

const byId = recipesById(parseRecipeCatalog(catalogJson));
const recipe = (id: string) => byId.get(id)!.recipe;

describe("buildLaunchRecipe", () => {
	it("points a recipe at its downloaded draft and projector, keeping its tuning and sampling", () => {
		expect(
			buildLaunchRecipe(
				recipe("qwen/qwen3.8-27b/geforce-rtx/windows/llama-cpp/30gb/q4-k-m/vision-dflash2"),
				"NVIDIA recipe",
				{ draft: "/models/q/draft.gguf", mmproj: "/models/q/mmproj-F16.gguf" },
			),
		).toEqual({
			title: "NVIDIA recipe",
			contextLength: 163_840,
			llamaFlags: {
				"backend-sampling": "true",
				"batch-size": "4096",
				"ubatch-size": "512",
				parallel: "1",
				"n-gpu-layers": "999",
				"spec-type": "draft-dflash",
				"spec-draft-n-max": "7",
				"spec-draft-backend-sampling": "true",
				"spec-draft-model": "/models/q/draft.gguf",
				mmproj: "/models/q/mmproj-F16.gguf",
			},
			sampling: {
				temperature: 1,
				topP: 0.95,
				topK: 20,
				minP: 0,
				presencePenalty: 0,
				repeatPenalty: 1,
			},
		});
	});

	it("drops speculative decoding when the draft it wants was not downloaded", () => {
		const { llamaFlags } = buildLaunchRecipe(
			recipe("google/gemma-4-26b-a4b/geforce-rtx/linux/llama-cpp/q4-k-m/mtp"),
			"NVIDIA recipe",
			{},
		);
		expect(Object.keys(llamaFlags).filter((flag) => flag.startsWith("spec-"))).toEqual([]);
		expect(llamaFlags).toMatchObject({ "no-mmproj": "true", "batch-size": "2048" });
		expect(llamaFlags).not.toHaveProperty("hf-repo");
		expect(llamaFlags).not.toHaveProperty("hf-repo-draft");
	});
});
