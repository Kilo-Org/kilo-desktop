import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { createGitClient } from "../client.js";
import {
	cleanupTestDirs,
	createTestDir,
	gitExec,
	initialize,
	makeCommit,
	noopLogger,
} from "../test/util.js";
import {
	createWorkingDirectoryPatch,
	GitNoCommonAncestorError,
	GitPatchTooLargeError,
	type PatchExec,
} from "./diff.js";
import type { GitPatchFile } from "./diff.js";

afterEach(cleanupTestDirs);

async function createPatchOrThrow(
	repoPath: string,
	options?: { cwd?: string; commitish?: string; tempDir?: string },
) {
	const patch = await createGitClient({
		path: repoPath,
		logger: noopLogger,
	}).createWorkingDirectoryPatch(options);
	if (patch === null) {
		throw new Error(`expected a patch for '${repoPath}'`);
	}
	return patch;
}

async function readPatchText(patch: GitPatchFile): Promise<string> {
	return readFile(patch.patchPath, "utf8");
}

async function removePatchFile(patch: GitPatchFile): Promise<void> {
	await rm(patch.patchPath, { force: true });
}

async function leftoverIndexDirs(): Promise<string[]> {
	return (await readdir(tmpdir())).filter((entry) => entry.startsWith("git-client-index-"));
}

const TEMP_DIR_ENV = ["TMPDIR", "TEMP", "TMP"] as const;

/**
 * Points `os.tmpdir()` at a fresh folder for the duration of `run`, so the
 * throwaway index dirs other tests (or packages) create at the same moment
 * in the shared OS temp dir can't pass for a leak.
 */
async function withPrivateTmpdir(run: () => Promise<void>): Promise<void> {
	const dir = await createTestDir("private-tmp");
	const saved = TEMP_DIR_ENV.map((name) => [name, process.env[name]] as const);
	for (const name of TEMP_DIR_ENV) process.env[name] = dir;
	try {
		await run();
	} finally {
		for (const [name, value] of saved) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}

describe("createWorkingDirectoryPatch", () => {
	it("diffs a new file as an all-additions hunk", async () => {
		const repoPath = await initialize("new-file");
		await makeCommit(repoPath, { entries: [{ path: "base.txt", contents: "base\n" }] });
		await writeFile(
			join(repoPath, "new-file.md"),
			"Lorem ipsum dolor sit amet,\nconsectetur adipiscing elit.\n",
		);

		const patch = await createPatchOrThrow(repoPath);
		expect(await readPatchText(patch)).toContain("diff --git a/new-file.md b/new-file.md");
		expect(await readPatchText(patch)).toContain("@@ -0,0 +1,2 @@");
		expect(await readPatchText(patch)).toContain("+Lorem ipsum dolor sit amet,");
		await removePatchFile(patch);
	});

	it("diffs a modified file with deletion then addition lines", async () => {
		const repoPath = await initialize("modified-file");
		await makeCommit(repoPath, {
			entries: [{ path: "file.txt", contents: "one\ntwo\nthree\nfour\n" }],
		});
		await writeFile(join(repoPath, "file.txt"), "one\nTWO\nfour\nfive\n");

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("-two");
		expect(text).toContain("-three");
		expect(text).toContain("+TWO");
		expect(text).toContain("+five");
	});

	it("still diffs a file that was staged and then modified again", async () => {
		const repoPath = await initialize("staged-then-modified");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "original\n" }] });
		await writeFile(join(repoPath, "file.txt"), "staged\n");
		await gitExec(["add", "file.txt"], repoPath);
		await writeFile(join(repoPath, "file.txt"), "staged and modified\n");

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("-original");
		expect(text).toContain("+staged and modified");
	});

	it("reports binary files as differing", async () => {
		const repoPath = await initialize("binary-file");
		await makeCommit(repoPath, {
			entries: [{ path: "image.bin", contents: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]) }],
		});
		await writeFile(join(repoPath, "image.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]));

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("diff --git a/image.bin b/image.bin");
		expect(text).toContain("Binary files");
		expect(text).toContain("differ");
	});

	it("emits rename headers with zero hunks for a pure rename", async () => {
		const repoPath = await initialize("pure-rename");
		await makeCommit(repoPath, { entries: [{ path: "foo", contents: "foo\n" }] });
		await gitExec(["mv", "foo", "bar"], repoPath);

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("diff --git a/foo b/bar");
		expect(text).toContain("rename from foo");
		expect(text).toContain("rename to bar");
		expect(text).not.toContain("@@");
	});

	it("shows only the modification hunks for a renamed and modified file", async () => {
		const repoPath = await initialize("rename-and-modify");
		const original = ["line 1", "line 2", "line 3", "line 4", "line 5", "line 6"];
		await makeCommit(repoPath, {
			entries: [{ path: "foo", contents: `${original.join("\n")}\n` }],
		});
		await gitExec(["mv", "foo", "bar"], repoPath);
		await writeFile(join(repoPath, "bar"), `${original.join("\n")}\nline 7\n`);

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		// Desktop's warning: without rename detection through the staged
		// machinery this would degrade to a diff with only additions.
		expect(text).toContain("rename from foo");
		expect(text).toContain("rename to bar");
		expect(text).toContain("+line 7");
		// Only the modification: the unchanged lines must not reappear as
		// additions.
		expect(text).not.toContain("+line 1");
	});

	it("handles an unborn repository with mixed state", async () => {
		const repoPath = await initialize("unborn-mixed-state");
		await writeFile(join(repoPath, "foo"), "WRITING THE FIRST LINE\n");
		await gitExec(["add", "foo"], repoPath);
		await writeFile(join(repoPath, "foo"), "WRITING OVER THE TOP\n");

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("new file mode");
		expect(text).toContain("@@ -0,0 +1 @@");
		expect(text).toContain("+WRITING OVER THE TOP");
		expect(text).not.toContain("-WRITING THE FIRST LINE");
	});

	it("shows a whole-file rewrite for an LF to CRLF line-ending change", async () => {
		const repoPath = await initialize("line-endings");
		const filePath = join(repoPath, "foo");
		const crlf = "\r\n";
		await writeFile(
			filePath,
			`WRITING MANY LINES ${crlf} USING THIS LINE ENDING ${crlf} TO SHOW THAT GIT${crlf} WILL INSERT IT WITHOUT CHANGING THING ${crlf} HA HA BUSINESS`,
		);
		await gitExec(["add", "foo"], repoPath);
		await gitExec(["commit", "-m", "commit first file with CRLF"], repoPath);

		// Change the on-the-fly conversion config like Desktop's test; the
		// working tree bytes have not been rewritten, only git's view of them.
		await gitExec(["config", "core.autocrlf", "true"], repoPath);
		await writeFile(filePath, `WRITING MANY LINES \n\n USING THIS LINE ENDING \n\n`);

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("@@");
	});

	it("preserves unicode content exactly", async () => {
		const repoPath = await initialize("unicode");
		const testString = "here are some cool characters: • é  漢字";
		await writeFile(join(repoPath, "foo"), testString);

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain(`+${testString}`);
	});

	it("captures the complete diff and never touches the real index", async () => {
		const repoPath = await initialize("complete-diff");
		await makeCommit(repoPath, {
			entries: [
				{ path: "staged.txt", contents: "original\n" },
				{ path: "unstaged.txt", contents: "original\n" },
			],
		});
		await writeFile(join(repoPath, "staged.txt"), "change A\n");
		await gitExec(["add", "staged.txt"], repoPath);
		await writeFile(join(repoPath, "unstaged.txt"), "change B\n");
		await writeFile(join(repoPath, "untracked.txt"), "change C\n");

		// Warm the real index's stat cache first: a plain `git status` writes
		// refreshed stat info opportunistically, which would otherwise make
		// the byte-identity comparison below flake for reasons unrelated to
		// the patch machinery.
		await gitExec(["status", "--porcelain=2", "-z"], repoPath);
		const indexBefore = await readFile(join(repoPath, ".git", "index"));
		const statusBefore = await gitExec(["status", "--porcelain=2", "-z"], repoPath);

		const patch = await createPatchOrThrow(repoPath);
		const text = await readPatchText(patch);
		expect(text).toContain("diff --git a/staged.txt b/staged.txt");
		expect(text).toContain("+change A");
		expect(text).toContain("diff --git a/unstaged.txt b/unstaged.txt");
		expect(text).toContain("+change B");
		expect(text).toContain("diff --git a/untracked.txt b/untracked.txt");
		expect(text).toContain("+change C");
		await removePatchFile(patch);

		// Core invariant: only change A remains staged, and the real index
		// file is byte-identical.
		const indexAfter = await readFile(join(repoPath, ".git", "index"));
		expect(indexAfter.equals(indexBefore)).toBe(true);
		const statusAfter = await gitExec(["status", "--porcelain=2", "-z"], repoPath);
		expect(statusAfter.stdout).toBe(statusBefore.stdout);
	});

	it("stages tree-wide from a cwd subdirectory", async () => {
		const repoPath = await initialize("cwd-subdirectory");
		await mkdir(join(repoPath, "nested"));
		await makeCommit(repoPath, {
			entries: [{ path: "root.txt", contents: "root\n" }],
		});
		await writeFile(join(repoPath, "nested", "leaf.txt"), "leaf\n");

		const patch = await createPatchOrThrow(repoPath, { cwd: join(repoPath, "nested") });
		const text = await readPatchText(patch);
		expect(text).toContain("diff --git a/nested/leaf.txt b/nested/leaf.txt");
		await removePatchFile(patch);
	});

	it("returns null outside a git repository", async () => {
		const dir = await createTestDir("not-a-repo");
		const patch = await createGitClient({
			path: dir,
			logger: noopLogger,
		}).createWorkingDirectoryPatch();
		expect(patch).toBeNull();
	});

	it("throws for an unknown explicit commitish", async () => {
		const repoPath = await initialize("bad-commitish");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "x\n" }] });
		await writeFile(join(repoPath, "file.txt"), "y\n");

		await expect(createPatchOrThrow(repoPath, { commitish: "no-such-ref" })).rejects.toThrow(
			/no-such-ref/,
		);
	});

	it("diffs against an explicit commitish", async () => {
		const repoPath = await initialize("explicit-commitish");
		await makeCommit(repoPath, { entries: [{ path: "a.txt", contents: "commit A\n" }] });
		await makeCommit(repoPath, { entries: [{ path: "b.txt", contents: "commit B\n" }] });

		const text = await readPatchText(await createPatchOrThrow(repoPath, { commitish: "HEAD~1" }));
		expect(text).toContain("diff --git a/b.txt b/b.txt");
		expect(text).toContain("+commit B");
	});

	it("respects skip-worktree entries like git status", async () => {
		const repoPath = await initialize("skip-worktree");
		await makeCommit(repoPath, {
			entries: [
				{ path: "a.txt", contents: "a\n" },
				{ path: "b.txt", contents: "b\n" },
			],
		});
		await gitExec(["update-index", "--skip-worktree", "a.txt"], repoPath);
		await rm(join(repoPath, "a.txt"));
		await writeFile(join(repoPath, "b.txt"), "changed\n");

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("+changed");
		expect(text).not.toContain("a.txt");
		expect(text).not.toContain("deleted file mode");
	});

	it("includes a force-added ignored file", async () => {
		const repoPath = await initialize("force-added-ignored");
		await makeCommit(repoPath, { entries: [{ path: ".gitignore", contents: "secret.txt\n" }] });
		await writeFile(join(repoPath, "secret.txt"), "force added\n");
		await gitExec(["add", "-f", "secret.txt"], repoPath);

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("diff --git a/secret.txt b/secret.txt");
		expect(text).toContain("+force added");
	});

	it("sees a same-size rewrite of a racily clean entry", async () => {
		// Racy git: an entry whose mtime is not older than the index file's is
		// re-checked by content. Copying the index must keep its mtime, or the
		// copy looks newer and the rewrite below passes the stat check.
		const repoPath = await initialize("racy-clean");
		await gitExec(["config", "core.checkStat", "minimal"], repoPath);
		await gitExec(["config", "core.trustctime", "false"], repoPath);
		const filePath = join(repoPath, "file.txt");
		const racyTime = new Date("2020-01-01T00:00:00Z");
		await writeFile(filePath, "before\n");
		await utimes(filePath, racyTime, racyTime);
		await gitExec(["add", "file.txt"], repoPath);
		await gitExec(["commit", "-m", "commit"], repoPath);
		await utimes(join(repoPath, ".git", "index"), racyTime, racyTime);
		await writeFile(filePath, "after!\n");
		await utimes(filePath, racyTime, racyTime);

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("+after!");
	});

	it("handles a fresh repository without an index", async () => {
		const repoPath = await initialize("no-index");
		await writeFile(join(repoPath, "first.txt"), "first\n");
		await expect(stat(join(repoPath, ".git", "index"))).rejects.toMatchObject({ code: "ENOENT" });

		const text = await readPatchText(await createPatchOrThrow(repoPath));
		expect(text).toContain("diff --git a/first.txt b/first.txt");
		expect(text).toContain("new file mode");
	});

	it("diffs a linked worktree against its own index", async () => {
		const repoPath = await initialize("linked-worktree");
		await makeCommit(repoPath, {
			entries: [
				{ path: "a.txt", contents: "a\n" },
				{ path: "b.txt", contents: "b\n" },
			],
		});
		const worktreePath = join(await createTestDir("linked-worktree-checkout"), "wt");
		await gitExec(["worktree", "add", "-b", "feature", worktreePath], repoPath);
		await gitExec(["update-index", "--skip-worktree", "a.txt"], worktreePath);
		await rm(join(worktreePath, "a.txt"));
		await writeFile(join(worktreePath, "b.txt"), "worktree change\n");

		const text = await readPatchText(await createPatchOrThrow(worktreePath));
		expect(text).toContain("+worktree change");
		expect(text).not.toContain("a.txt");
	});

	it("rejects an empty or dash-prefixed commitish before any git exec", async () => {
		// An empty or dash-prefixed value would become an option to `rev-parse` /
		// `read-tree` (e.g. `--upload-pack=…`), so it must be rejected at
		// the entry, not by the spawned git.
		const exec = vi.fn(async () =>
			Promise.reject(new Error("exec must not run")),
		) as unknown as PatchExec;

		await expect(
			createWorkingDirectoryPatch(exec, { commitish: "--upload-pack=evil" }),
		).rejects.toThrow(/Invalid commitish/);
		await expect(createWorkingDirectoryPatch(exec, { commitish: "" })).rejects.toThrow(
			/Invalid commitish/,
		);
		expect(exec).not.toHaveBeenCalled();
	});

	it("produces an empty patch for a clean working tree", async () => {
		const repoPath = await initialize("clean");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "x\n" }] });

		const patch = await createPatchOrThrow(repoPath);
		expect(patch.byteLength).toBe(0);
		const onDisk = await stat(patch.patchPath);
		expect(onDisk.size).toBe(0);
		await removePatchFile(patch);
	});

	it("throws when the patch exceeds the size cap", async () => {
		const repoPath = await initialize("too-large");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "x\n" }] });
		await writeFile(join(repoPath, "file.txt"), "y\n");

		const result = createGitClient({
			path: repoPath,
			logger: noopLogger,
		}).createWorkingDirectoryPatch({ maxBytes: 4 });

		await expect(result).rejects.toBeInstanceOf(GitPatchTooLargeError);
		await expect(result).rejects.toThrow(/too large/);
		const error = (await result.catch((caught: unknown) => caught)) as GitPatchTooLargeError;
		expect(error.maxBytes).toBe(4);
		expect(error.byteLength).toBeGreaterThan(error.maxBytes);
	});

	it("leaves the git dir untouched under core.splitIndex", async () => {
		const repoPath = await initialize("split-index");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "x\n" }] });
		await gitExec(["config", "core.splitIndex", "true"], repoPath);
		await gitExec(["update-index", "--split-index"], repoPath);
		await writeFile(join(repoPath, "file.txt"), "y\n");
		await writeFile(join(repoPath, "untracked.txt"), "z\n");

		const gitDirBefore = (await readdir(join(repoPath, ".git"))).sort();
		await removePatchFile(await createPatchOrThrow(repoPath));

		expect((await readdir(join(repoPath, ".git"))).sort()).toEqual(gitDirBefore);
	});

	it("removes the throwaway index dir but leaves the patch file to the caller", async () => {
		const repoPath = await initialize("cleanup");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "x\n" }] });
		await writeFile(join(repoPath, "file.txt"), "y\n");

		await withPrivateTmpdir(async () => {
			const patch = await createPatchOrThrow(repoPath);
			const patchPath = patch.patchPath;
			expect((await stat(patchPath)).size).toBeGreaterThan(0);
			// The throwaway index dir never outlives the call — no entries leaked.
			expect(await leftoverIndexDirs()).toEqual([]);
			// The patch file does, until the caller removes it.
			await rm(patchPath, { force: true });
			await expect(stat(patchPath)).rejects.toMatchObject({ code: "ENOENT" });
			// Removing an already-removed patch file is a no-op.
			await rm(patchPath, { force: true });
		});
	});

	it("writes the patch file into the provided tempDir", async () => {
		const baseDir = await createTestDir("patch-base");
		const repoPath = await initialize("tempdir-option");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "x\n" }] });
		await writeFile(join(repoPath, "file.txt"), "y\n");

		const patch = await createPatchOrThrow(repoPath, { tempDir: baseDir });
		expect(patch.patchPath.startsWith(`${baseDir}${sep}`)).toBe(true);
		expect(patch.patchPath.endsWith(".patch")).toBe(true);
		await removePatchFile(patch);
	});
});

describe("createCommitRangePatch", () => {
	it("diffs committed changes since merge-base and excludes working-tree edits and base-only commits", async () => {
		const repoPath = await initialize("commit-range-basic");
		await makeCommit(repoPath, {
			entries: [
				{ path: "shared.txt", contents: "base\n" },
				{ path: "base-only.txt", contents: "base\n" },
			],
		});
		const defaultBranch = (
			await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)
		).stdout.trim();
		await gitExec(["checkout", "-b", "feature"], repoPath);
		await makeCommit(repoPath, {
			entries: [
				{ path: "shared.txt", contents: "feature-committed\n" },
				{ path: "added.txt", contents: "new file\n" },
			],
		});
		// Advance the base branch so a two-dot diff would wrongly show base-only.txt.
		await gitExec(["checkout", defaultBranch], repoPath);
		await makeCommit(repoPath, {
			entries: [{ path: "base-only.txt", contents: "advanced-on-base\n" }],
		});
		await gitExec(["checkout", "feature"], repoPath);
		// Dirty the working tree with unstaged + untracked files — must be excluded.
		await writeFile(join(repoPath, "shared.txt"), "uncommitted-edit\n");
		await writeFile(join(repoPath, "untracked.txt"), "not committed\n");

		const client = createGitClient({ path: repoPath, logger: noopLogger });
		const patch = await client.createCommitRangePatch({ base: `refs/heads/${defaultBranch}` });
		expect(patch).not.toBeNull();
		const text = await readPatchText(patch!);
		expect(text).toContain("diff --git a/shared.txt b/shared.txt");
		expect(text).toContain("-base");
		expect(text).toContain("+feature-committed");
		expect(text).toContain("diff --git a/added.txt b/added.txt");
		expect(text).not.toContain("uncommitted-edit");
		expect(text).not.toContain("untracked.txt");
		expect(text).not.toContain("base-only.txt");
		await removePatchFile(patch!);
	});

	it("returns a zero-byte patch when HEAD equals the base commit", async () => {
		const repoPath = await initialize("commit-range-empty");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "same\n" }] });
		const defaultBranch = (
			await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)
		).stdout.trim();

		const client = createGitClient({ path: repoPath, logger: noopLogger });
		const patch = await client.createCommitRangePatch({ base: `refs/heads/${defaultBranch}` });
		expect(patch?.byteLength).toBe(0);
		await removePatchFile(patch!);
	});

	it("returns a zero-byte patch on an unborn HEAD", async () => {
		const repoPath = await initialize("commit-range-unborn");
		const client = createGitClient({ path: repoPath, logger: noopLogger });
		const patch = await client.createCommitRangePatch({ base: "refs/heads/main" });
		expect(patch?.byteLength).toBe(0);
		await removePatchFile(patch!);
	});

	it("returns null outside a git repository", async () => {
		const dir = await createTestDir("commit-range-non-repo");
		const client = createGitClient({ path: dir, logger: noopLogger });
		expect(await client.createCommitRangePatch({ base: "refs/heads/main" })).toBeNull();
	});

	it("throws GitNoCommonAncestorError for unrelated histories (orphan branch)", async () => {
		const repoPath = await initialize("commit-range-orphan");
		await makeCommit(repoPath, { entries: [{ path: "main.txt", contents: "main\n" }] });
		const defaultBranch = (
			await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)
		).stdout.trim();
		await gitExec(["checkout", "--orphan", "orphan-branch"], repoPath);
		await gitExec(["rm", "-rf", "."], repoPath);
		await makeCommit(repoPath, { entries: [{ path: "orphan.txt", contents: "orphan\n" }] });

		const client = createGitClient({ path: repoPath, logger: noopLogger });
		await expect(
			client.createCommitRangePatch({ base: `refs/heads/${defaultBranch}` }),
		).rejects.toBeInstanceOf(GitNoCommonAncestorError);
	});

	it("rejects dash-prefixed base refs before spawning git", async () => {
		const repoPath = await initialize("commit-range-dash");
		const client = createGitClient({ path: repoPath, logger: noopLogger });
		await expect(client.createCommitRangePatch({ base: "--all" })).rejects.toThrow(/Invalid base/u);
	});

	it("throws GitPatchTooLargeError and removes the temp patch when exceeding maxBytes", async () => {
		const repoPath = await initialize("commit-range-too-large");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "base\n" }] });
		const defaultBranch = (
			await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)
		).stdout.trim();
		await gitExec(["checkout", "-b", "feature"], repoPath);
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "x".repeat(500) }] });

		const baseDir = await createTestDir("commit-range-limit");
		const client = createGitClient({ path: repoPath, logger: noopLogger });
		await expect(
			client.createCommitRangePatch({
				base: `refs/heads/${defaultBranch}`,
				maxBytes: 10,
				tempDir: baseDir,
			}),
		).rejects.toBeInstanceOf(GitPatchTooLargeError);
		expect(await readdir(baseDir)).toEqual([]);
	});

	it("disambiguates a full refname when a tag shares the branch name", async () => {
		const repoPath = await initialize("commit-range-tag-ambiguity");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "v1\n" }] });
		const defaultBranch = (
			await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)
		).stdout.trim();
		// Create a tag at v1 with the exact same short name as the default branch,
		// then advance the branch to v2 so refs/tags/<branch> and refs/heads/<branch> diverge.
		await gitExec(["tag", defaultBranch], repoPath);
		await makeCommit(repoPath, { entries: [{ path: "base-only.txt", contents: "on-branch\n" }] });
		const branchTipSha = (await gitExec(["rev-parse", "HEAD"], repoPath)).stdout.trim();
		await gitExec(["checkout", "-b", "feature"], repoPath);
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "v3\n" }] });

		const client = createGitClient({ path: repoPath, logger: noopLogger });
		const patch = await client.createCommitRangePatch({ base: `refs/heads/${defaultBranch}` });
		const text = await readPatchText(patch!);
		expect(patch?.mergeBase).toBe(branchTipSha);
		expect(text).toContain("+v3");
		expect(text).not.toContain("base-only.txt");
		await removePatchFile(patch!);
	});

	it("skips a lazy base resolver for unborn HEAD and returns mergeBase/headSha on commits", async () => {
		const repoPath = await initialize("commit-range-lazy-base");
		const client = createGitClient({ path: repoPath, logger: noopLogger });
		let resolverCalls = 0;

		const unborn = await client.createCommitRangePatch({
			base: async () => {
				resolverCalls += 1;
				return "refs/heads/main";
			},
		});
		expect(unborn?.byteLength).toBe(0);
		expect(unborn?.mergeBase).toBeUndefined();
		expect(resolverCalls).toBe(0);
		if (unborn) await removePatchFile(unborn);

		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "v1\n" }] });
		const baseSha = (await gitExec(["rev-parse", "HEAD"], repoPath)).stdout.trim();
		const defaultBranch = (
			await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)
		).stdout.trim();
		await gitExec(["checkout", "-b", "feature"], repoPath);
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "v2\n" }] });
		const headSha = (await gitExec(["rev-parse", "HEAD"], repoPath)).stdout.trim();

		const patch = await client.createCommitRangePatch({
			base: async () => {
				resolverCalls += 1;
				return `refs/heads/${defaultBranch}`;
			},
		});
		expect(resolverCalls).toBe(1);
		expect(patch?.mergeBase).toBe(baseSha);
		expect(patch?.headSha).toBe(headSha);
		expect(await readPatchText(patch!)).toContain("+v2");
		await removePatchFile(patch!);
	});

	it("pins the probed HEAD SHA when HEAD moves while resolving the lazy base", async () => {
		const repoPath = await initialize("commit-range-pinned-head");
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "v1\n" }] });
		const defaultBranch = (
			await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)
		).stdout.trim();
		await gitExec(["checkout", "-b", "feature"], repoPath);
		await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "v2\n" }] });
		const firstHeadSha = (await gitExec(["rev-parse", "HEAD"], repoPath)).stdout.trim();

		const client = createGitClient({ path: repoPath, logger: noopLogger });
		const patch = await client.createCommitRangePatch({
			base: async () => {
				// Simulate a concurrent commit moving HEAD before merge-base and diff run.
				await makeCommit(repoPath, { entries: [{ path: "file.txt", contents: "v3\n" }] });
				return `refs/heads/${defaultBranch}`;
			},
		});

		expect(patch?.headSha).toBe(firstHeadSha);
		const text = await readPatchText(patch!);
		expect(text).toContain("+v2");
		expect(text).not.toContain("+v3");
		await removePatchFile(patch!);
	});
});
