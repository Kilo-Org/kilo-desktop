import { describe, expect, it, vi } from "vitest";

import { FileLinkSuffixes, parentSuffixesByPath } from "./file-link-suffixes.js";

describe("parentSuffixesByPath", () => {
	it("tells same-named files apart by their nearest parent folders, at least two deep", () => {
		expect(
			parentSuffixesByPath([
				"a/src/index.ts",
				"b/src/index.ts",
				"apps/desktop/AGENTS.md",
				"AGENTS.md",
				"README.md",
			]),
		).toEqual(
			new Map([
				["a/src/index.ts", "a/src"],
				["b/src/index.ts", "b/src"],
				["apps/desktop/AGENTS.md", "apps/desktop"],
			]),
		);
	});
});

describe("FileLinkSuffixes", () => {
	it("adds a suffix while another chip shows a same-named file, and drops it after", () => {
		const suffixes = new FileLinkSuffixes();
		const listener = vi.fn();
		suffixes.subscribe(listener);

		const releaseFirst = suffixes.register("x/one/index.ts");
		expect(suffixes.suffixFor("x/one/index.ts")).toBeUndefined();
		const releaseSecond = suffixes.register("x/two/index.ts");
		expect(suffixes.suffixFor("x/one/index.ts")).toBe("x/one");
		releaseSecond();
		expect(suffixes.suffixFor("x/one/index.ts")).toBeUndefined();
		releaseFirst();
		expect(listener).toHaveBeenCalledTimes(4);
	});
});
