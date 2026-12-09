import path from "node:path";

import { describe, expect, it } from "vitest";

import { createPagesPackagingPlan } from "./index.js";

describe("createPagesPackagingPlan", () => {
	it("returns pages-server and celld extraResources when staged on supported targets", () => {
		const pluginRoot = "/plugin/pages";
		const existing = new Set([
			path.join(pluginRoot, "resources/pages-server/build-receipt.json"),
			path.join(pluginRoot, "resources/pages-server/staged.json"),
			path.join(pluginRoot, "resources/celld/darwin-arm64/celld"),
			path.join(pluginRoot, "resources/celld/darwin-arm64/staged.json"),
		]);

		expect(
			createPagesPackagingPlan({
				pluginRoot,
				platform: "darwin",
				arch: "arm64",
				exists: (filePath) => existing.has(filePath),
			}),
		).toEqual({
			extraResources: [
				path.join(pluginRoot, "resources/pages-server"),
				path.join(pluginRoot, "resources/celld"),
			],
		});
	});

	it("throws when a required staged asset is missing on a supported target", () => {
		expect(() =>
			createPagesPackagingPlan({
				pluginRoot: "/plugin/pages",
				platform: "linux",
				arch: "x64",
				exists: () => false,
			}),
		).toThrow(/Staged Pages asset is missing/);
	});

	it("returns an empty plan on unsupported targets (win32 and darwin-x64)", () => {
		for (const [platform, arch] of [
			["darwin", "x64"],
			["win32", "x64"],
			["win32", "arm64"],
		] as const) {
			expect(
				createPagesPackagingPlan({
					pluginRoot: "/plugin/pages",
					platform,
					arch,
					exists: () => false,
				}),
			).toEqual({ extraResources: [] });
		}
	});
});
