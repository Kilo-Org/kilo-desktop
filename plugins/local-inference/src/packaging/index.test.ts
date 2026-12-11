import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, it } from "vitest";

import manifest from "../../plugin.json";

import { createLocalInferencePackagingPlan } from "./index";

const require = createRequire(import.meta.url);

describe("local inference packaging", () => {
	const pluginRoot = path.resolve("/plugin/local-inference");
	const stagedPlugin = path.join(pluginRoot, "resources/local-inference-kilo-plugin");

	it("ships the built Kilo plugin as an app resource", () => {
		const plan = createLocalInferencePackagingPlan({
			pluginRoot,
			exists: (candidate) => candidate === path.join(stagedPlugin, "index.js"),
		});

		expect(plan).toEqual({ extraResources: [stagedPlugin] });
	});

	it("ships the file its manifest contributes to Kilo", () => {
		const [extension] = manifest.contributes.extensions["kilo.core/agent-extension"];
		const contributed = extension!.path.replace("${resources}", path.join(pluginRoot, "resources"));

		expect(path.dirname(contributed)).toBe(stagedPlugin);
		expect(path.basename(contributed)).toBe("index.js");
	});

	it("fails before packaging when the Kilo plugin was not built", () => {
		expect(() => createLocalInferencePackagingPlan({ pluginRoot, exists: () => false })).toThrow(
			/local-inference plugin's prepare-assets script/,
		);
	});

	it("resolves the installed plugin root when none is given", () => {
		const plan = createLocalInferencePackagingPlan({ exists: () => true });

		const installedRoot = path.dirname(
			require.resolve("@kilo-desktop/plugin-local-inference/plugin.json"),
		);
		expect(plan.extraResources).toEqual([
			path.join(installedRoot, "resources/local-inference-kilo-plugin"),
		]);
	});
});
