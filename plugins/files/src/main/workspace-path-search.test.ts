import { execFile } from "node:child_process";
import fs from "node:fs";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveGitBinary } from "./git-binary";
import { WorkspacePathSearch } from "./workspace-path-search";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function tempRoot(): Promise<string> {
	const dir = await realpath(
		(await mkdir(path.join(os.tmpdir(), `kilo-search-${crypto.randomUUID()}`), {
			recursive: true,
		})) ?? "",
	);
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("WorkspacePathSearch", () => {
	it("ranks exact basename, prefix, basename substring, and path substring matches without fuzzy subsequences", async () => {
		const root = await tempRoot();
		const index = new WorkspacePathSearch({
			listGitFiles: async () => [
				"src/components/FileViewerPanel.tsx",
				"src/utils/viewer.ts",
				"docs/preview-notes.md",
				"viewer/index.ts",
				"viewer",
				"src/very/deep/v_i_e_w_e_r.ts",
			],
		});

		const result = await index.search(root, "viewer");
		expect(result).toEqual({
			paths: [
				"viewer",
				"viewer/",
				"src/utils/viewer.ts",
				"src/components/FileViewerPanel.tsx",
				"viewer/index.ts",
			],
			truncated: false,
		});
	});

	it("returns empty results for blank queries without enumerating the workspace", async () => {
		const root = await tempRoot();
		const listGitFiles = vi.fn(async () => ["a.ts"]);
		const index = new WorkspacePathSearch({ listGitFiles });

		await expect(index.search(root, "   ")).resolves.toEqual({ paths: [], truncated: false });
		expect(listGitFiles).not.toHaveBeenCalled();
	});

	it("searches workspaces with more than 25,000 files without truncating the index", async () => {
		const root = await tempRoot();
		const largeRepo = Array.from(
			{ length: 30_000 },
			(_, i) => `packages/pkg-${String(i)}/index.ts`,
		);
		largeRepo.push("zzz/needle-target.tsx");
		const index = new WorkspacePathSearch({
			listGitFiles: async () => largeRepo,
		});

		const result = await index.search(root, "needle-target");
		expect(result).toEqual({
			paths: ["zzz/needle-target.tsx"],
			truncated: false,
		});
	});

	it("caps returned matches to limit and reports truncated when more exist", async () => {
		const root = await tempRoot();
		const files = Array.from({ length: 10 }, (_, i) => `src/item-${String(i)}.ts`);
		const index = new WorkspacePathSearch({
			listGitFiles: async () => files,
		});

		const result = await index.search(root, "item", { limit: 3 });
		expect(result.paths).toHaveLength(3);
		expect(result.truncated).toBe(true);
	});

	it("filters out .git and .kilo/worktrees paths even if returned by git", async () => {
		const root = await tempRoot();
		const index = new WorkspacePathSearch({
			listGitFiles: async () => [
				".git/config",
				".kilo/worktrees/kilo-a/src/app.ts",
				".kilo/config.json",
				"src/app.ts",
			],
		});

		const result = await index.search(root, "app");
		expect(result).toEqual({ paths: ["src/app.ts"], truncated: false });
	});

	it("caches the index across keystrokes and rebuilds when refreshed or invalidated", async () => {
		const root = await tempRoot();
		let files = ["src/a.ts"];
		const listGitFiles = vi.fn(async () => files);
		const index = new WorkspacePathSearch({ listGitFiles, cacheTtlMs: 60_000 });

		await expect(index.search(root, "a")).resolves.toEqual({
			paths: ["src/a.ts"],
			truncated: false,
		});
		await expect(index.search(root, "src")).resolves.toEqual({
			paths: ["src/", "src/a.ts"],
			truncated: false,
		});
		expect(listGitFiles).toHaveBeenCalledTimes(1);

		files = ["src/a.ts", "src/b.ts"];
		await expect(index.search(root, "b", { refresh: true })).resolves.toEqual({
			paths: ["src/b.ts"],
			truncated: false,
		});
		expect(listGitFiles).toHaveBeenCalledTimes(2);

		files = ["src/a.ts", "src/b.ts", "src/gamma.ts"];
		index.invalidate(root);
		await expect(index.search(root, "gamma")).resolves.toEqual({
			paths: ["src/gamma.ts"],
			truncated: false,
		});
		expect(listGitFiles).toHaveBeenCalledTimes(3);
	});

	it("falls back to filesystem walk when git enumeration returns null or fails, respecting .gitignore", async () => {
		const root = await tempRoot();
		await mkdir(path.join(root, "src"), { recursive: true });
		await mkdir(path.join(root, "node_modules", "dep"), { recursive: true });
		await mkdir(path.join(root, ".kilo", "worktrees", "wt1"), { recursive: true });
		await writeFile(path.join(root, ".gitignore"), "node_modules/\nsecret.env\n");
		await writeFile(path.join(root, "secret.env"), "x");
		await writeFile(path.join(root, "node_modules", "dep", "target.js"), "x");
		await writeFile(path.join(root, ".kilo", "worktrees", "wt1", "target.ts"), "x");
		await writeFile(path.join(root, "src", "target.ts"), "export {};");

		const index = new WorkspacePathSearch({
			listGitFiles: async () => null,
		});

		await expect(index.search(root, "target")).resolves.toEqual({
			paths: ["src/target.ts"],
			truncated: false,
		});
		await expect(index.search(root, "secret")).resolves.toEqual({
			paths: [],
			truncated: false,
		});
	});

	it("prunes gitignored directories before descending and supports nested .gitignore + negation", async () => {
		const root = await tempRoot();
		await mkdir(path.join(root, "node_modules", "deep-pkg"), { recursive: true });
		await mkdir(path.join(root, "src", "generated"), { recursive: true });
		await writeFile(path.join(root, ".gitignore"), "node_modules/\n*.log\n!keep.log\n");
		await writeFile(path.join(root, "debug.log"), "ignored");
		await writeFile(path.join(root, "keep.log"), "kept");
		await writeFile(path.join(root, "node_modules", "deep-pkg", "index.js"), "ignored");
		await writeFile(path.join(root, "src", ".gitignore"), "generated/\n");
		await writeFile(path.join(root, "src", "generated", "out.ts"), "ignored");
		await writeFile(path.join(root, "src", "app.ts"), "kept");

		const readDirs: string[] = [];
		const spyFs: typeof fs = {
			...fs,
			promises: {
				...fs.promises,
				readdir: (async (dir: fs.PathLike, options?: unknown) => {
					readDirs.push(String(dir));
					return (fs.promises.readdir as (...args: unknown[]) => Promise<unknown>)(dir, options);
				}) as typeof fs.promises.readdir,
			},
		};
		const index = new WorkspacePathSearch({
			listGitFiles: async () => null,
			fileSystem: spyFs,
		});

		await expect(index.search(root, "log")).resolves.toEqual({
			paths: ["keep.log"],
			truncated: false,
		});
		await expect(index.search(root, "out")).resolves.toEqual({
			paths: [],
			truncated: false,
		});
		await expect(index.search(root, "app")).resolves.toEqual({
			paths: ["src/app.ts"],
			truncated: false,
		});
		// Never descended into node_modules or src/generated.
		expect(readDirs.some((dir) => dir.includes("node_modules"))).toBe(false);
		expect(readDirs.some((dir) => dir.includes("generated"))).toBe(false);
	});

	it("handles character classes and adversarial backtracking .gitignore rules in linear time", async () => {
		const root = await tempRoot();
		await mkdir(path.join(root, "Bin"), { recursive: true });
		await writeFile(
			path.join(root, ".gitignore"),
			[`${"*a".repeat(25)}b`, `${"**/".repeat(20)}never-matches`, "*.py[cod]", "[Bb]in/"].join(
				"\n",
			),
		);
		await writeFile(path.join(root, `${"a".repeat(60)}c`), "safe");
		await writeFile(path.join(root, "cache.pyc"), "ignored");
		await writeFile(path.join(root, "keep.py"), "kept");
		await writeFile(path.join(root, "Bin", "tool.exe"), "ignored");

		const index = new WorkspacePathSearch({ listGitFiles: async () => null });
		await expect(index.search(root, "py")).resolves.toEqual({
			paths: ["keep.py"],
			truncated: false,
		});
		await expect(index.search(root, "tool")).resolves.toEqual({
			paths: [],
			truncated: false,
		});
		await expect(index.search(root, "aaaa")).resolves.toEqual({
			paths: [`${"a".repeat(60)}c`],
			truncated: false,
		});
	});

	it("omits unstaged deleted tracked files when enumerating a git worktree", async () => {
		const root = await tempRoot();
		await execFileAsync("git", ["init"], { cwd: root });
		await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: root });
		await execFileAsync("git", ["config", "user.name", "Test"], { cwd: root });
		await writeFile(path.join(root, "keep.ts"), "export const a = 1;\n");
		await writeFile(path.join(root, "removed.ts"), "export const b = 2;\n");
		await execFileAsync("git", ["add", "."], { cwd: root });
		await execFileAsync("git", ["commit", "-m", "init"], { cwd: root });
		await rm(path.join(root, "removed.ts"));

		const index = new WorkspacePathSearch();
		await expect(index.search(root, "removed")).resolves.toEqual({
			paths: [],
			truncated: false,
		});
		await expect(index.search(root, "keep")).resolves.toEqual({
			paths: ["keep.ts"],
			truncated: false,
		});
	});

	it("prevents stale in-flight builds from overwriting cache after invalidate or refresh", async () => {
		const root = await tempRoot();
		let resolveFirst!: (files: readonly string[]) => void;
		let call = 0;
		const index = new WorkspacePathSearch({
			cacheTtlMs: 60_000,
			listGitFiles: async () => {
				call += 1;
				if (call === 1) {
					return new Promise((resolve) => {
						resolveFirst = resolve;
					});
				}
				return ["fresh.ts"];
			},
		});

		const firstSearch = index.search(root, "fresh");
		index.invalidate(root);
		const secondResult = await index.search(root, "fresh");
		expect(secondResult).toEqual({ paths: ["fresh.ts"], truncated: false });

		resolveFirst(["stale.ts"]);
		await firstSearch;

		// Subsequent search must still observe fresh.ts, not the stale build.
		await expect(index.search(root, "stale")).resolves.toEqual({ paths: [], truncated: false });
		await expect(index.search(root, "fresh")).resolves.toEqual({
			paths: ["fresh.ts"],
			truncated: false,
		});
	});

	it("bounds fallback filesystem walks via walkMaxEntries", async () => {
		const root = await tempRoot();
		await Promise.all(
			Array.from({ length: 12 }, (_, i) =>
				writeFile(path.join(root, `entry-${String(i)}.ts`), "x"),
			),
		);
		const index = new WorkspacePathSearch({
			listGitFiles: async () => null,
			walkMaxEntries: 5,
		});

		const result = await index.search(root, "entry-");
		expect(result.paths).toHaveLength(5);
	});

	it("honors LOCAL_GIT_DIRECTORY in resolveGitBinary", async () => {
		const resolved = await resolveGitBinary({
			LOCAL_GIT_DIRECTORY: "/custom/git-dist",
			PATH: "",
		});
		const expected =
			process.platform === "win32"
				? path.join(path.resolve("/custom/git-dist"), "cmd", "git.exe")
				: path.join(path.resolve("/custom/git-dist"), "bin", "git");
		expect(resolved).toBe(expected);
	});
});
