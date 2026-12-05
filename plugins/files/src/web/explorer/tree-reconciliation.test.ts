import { describe, expect, it } from "vitest";

import { parentDirectoryForChange } from "./file-tree-watcher";
import {
	ancestorDirectories,
	mergeTreePaths,
	normalizeDirectoryKey,
	pruneVanishedDirectories,
	reconcileTreePaths,
} from "./tree-reconciliation";

describe("tree-reconciliation", () => {
	it("normalizes directory keys and extracts ancestor directories root-first", () => {
		expect(normalizeDirectoryKey("")).toBe("");
		expect(normalizeDirectoryKey("src/")).toBe("src");
		expect(normalizeDirectoryKey("src/lib/")).toBe("src/lib");

		expect(ancestorDirectories("readme.md")).toEqual([""]);
		expect(ancestorDirectories("src/index.ts")).toEqual(["", "src"]);
		expect(ancestorDirectories("a/b/c.ts")).toEqual(["", "a", "a/b"]);
		expect(ancestorDirectories("a/b/")).toEqual(["", "a"]);
	});

	it("merges loaded directory listings and search matches with ancestor directory stubs", () => {
		const listings = new Map<string, readonly string[]>([
			["", ["docs/", "src/", "README.md"]],
			["src", ["src/index.ts"]],
		]);

		expect(mergeTreePaths(listings)).toEqual(["docs/", "README.md", "src/", "src/index.ts"]);
		expect(mergeTreePaths(listings, ["packages/ui/Button.tsx", "src/index.ts"])).toEqual([
			"docs/",
			"packages/",
			"packages/ui/",
			"packages/ui/Button.tsx",
			"README.md",
			"src/",
			"src/index.ts",
		]);
	});

	it("prunes loaded directories that vanished from their parent listing", () => {
		const listings = new Map<string, readonly string[]>([
			["", ["docs/"]],
			["docs", ["docs/guide/"]],
			["src", ["src/utils/"]],
		]);

		expect(
			pruneVanishedDirectories(["", "docs", "docs/guide", "src", "src/utils"], listings),
		).toEqual(["", "docs", "docs/guide"]);
	});

	it("plans noop, reset, and ordered incremental batch operations", () => {
		expect(reconcileTreePaths(["a.ts", "src/"], ["a.ts", "src/"])).toEqual({ kind: "noop" });
		expect(reconcileTreePaths([], ["a.ts", "src/"])).toEqual({ kind: "reset" });
		expect(reconcileTreePaths(["foo"], ["foo/"])).toEqual({ kind: "reset" });

		expect(
			reconcileTreePaths(
				["docs/", "old.ts", "removed/", "removed/child.ts", "src/"],
				["docs/", "src/", "src/index.ts", "src/nested/", "src/nested/a.ts"],
			),
		).toEqual({
			kind: "batch",
			operations: [
				{ type: "remove", path: "old.ts" },
				{ type: "remove", path: "removed/", recursive: true },
				{ type: "add", path: "src/index.ts" },
				{ type: "add", path: "src/nested/" },
				{ type: "add", path: "src/nested/a.ts" },
			],
		});
	});

	it("falls back to reset when the diff exceeds the batch threshold", () => {
		const previous = ["root.ts"];
		const next = [
			"root.ts",
			...Array.from({ length: 260 }, (_, index) => `file-${String(index)}.ts`),
		];
		expect(reconcileTreePaths(previous, next)).toEqual({ kind: "reset" });
	});

	it("maps watcher event paths to their workspace-relative parent directory key", () => {
		expect(parentDirectoryForChange("/workspace", "/workspace/README.md")).toBe("");
		expect(parentDirectoryForChange("/workspace/", "/workspace/src/index.ts")).toBe("src");
		expect(parentDirectoryForChange("/workspace", "/workspace/a/b/c.ts")).toBe("a/b");
		expect(parentDirectoryForChange("/workspace", "/workspace")).toBe("");
		expect(parentDirectoryForChange("/workspace", "/other/file.ts")).toBeNull();
		expect(parentDirectoryForChange("C:\\Workspace", "c:\\workspace\\src\\app.ts")).toBe("src");
		expect(parentDirectoryForChange("C:\\Workspace", "C:\\Workspace\\new.txt")).toBe("");
	});
});
