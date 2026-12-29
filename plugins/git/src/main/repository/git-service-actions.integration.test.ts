import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { folders as workspaceFolders } from "./test-workspace-access";
import { GitService } from "./git-service";

const directories: string[] = [];
const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

afterEach(() => {
	for (const directory of directories.splice(0)) {
		fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
});

function git(cwd: string, args: string[]): string {
	return execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
}

function tempDir(): string {
	// `.native` expands Windows 8.3 short names (e.g. C:\Users\RUNNER~1) so the
	// registered workspace folder matches the long path git worktree list returns.
	const directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "git-actions-")));
	directories.push(directory);
	return directory;
}

function initRepo(): string {
	const repo = tempDir();
	git(repo, ["init", "-b", "main"]);
	git(repo, ["config", "user.email", "git-plugin@example.com"]);
	git(repo, ["config", "user.name", "Git Plugin Test"]);
	git(repo, ["config", "commit.gpgsign", "false"]);
	return repo;
}

function commitFile(repo: string, file: string, contents: string, message: string): void {
	fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
	fs.writeFileSync(path.join(repo, file), contents);
	git(repo, ["add", file]);
	git(repo, ["commit", "-m", message]);
}

function service(...folders: string[]): GitService {
	return new GitService({
		logger,
		workspaces: workspaceFolders(...folders),
	});
}

describe("GitService repository actions (real git)", () => {
	it("commits exactly the index staged for message generation", async () => {
		const repo = initRepo();
		commitFile(repo, "a.txt", "one\n", "initial");
		fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
		fs.writeFileSync(path.join(repo, "new.txt"), "new\n");
		const gitService = service(repo);

		const context = await gitService.stageChanges(repo);
		fs.writeFileSync(path.join(repo, "late.txt"), "written while generating\n");
		await gitService.commit(repo, "Add two");

		expect(context.diffPatch).toContain("+two");
		expect(context.diffPatch).toContain("new.txt");
		expect(context.recentCommitSubjects).toEqual(["initial"]);
		expect(git(repo, ["show", "--name-only", "--format=", "HEAD"]).split("\n").sort()).toEqual([
			"a.txt",
			"new.txt",
		]);
		expect(git(repo, ["status", "--porcelain"])).toBe("?? late.txt");
	});

	it("says whether a fetch ran, or one a moment ago stood in for it", async () => {
		const remote = initRepo();
		commitFile(remote, "a.txt", "one\n", "initial");
		const repo = path.join(tempDir(), "clone");
		git(remote, ["clone", remote, repo]);
		const gitService = service(repo);

		await expect(gitService.fetch(repo)).resolves.toBe(true);
		await expect(gitService.fetch(repo)).resolves.toBe(false);
	});

	it("counts tracked and untracked changed lines, skipping binary files", async () => {
		const repo = initRepo();
		commitFile(repo, "a.txt", "one\ntwo\nthree\n", "initial");
		fs.writeFileSync(path.join(repo, "a.txt"), "one\n++ plus-prefixed\nthree\n");
		fs.writeFileSync(path.join(repo, "untracked.txt"), "x\ny");
		fs.writeFileSync(path.join(repo, "blob.bin"), Buffer.from([0, 1, 2, 3]));

		await expect(service(repo).workingTreeStats(repo)).resolves.toEqual({
			additions: 3,
			deletions: 1,
		});
	});

	it("counts changes in an unborn repository against the empty tree", async () => {
		const repo = initRepo();
		fs.writeFileSync(path.join(repo, "staged.txt"), "a\nb\n");
		git(repo, ["add", "staged.txt"]);

		await expect(service(repo).workingTreeStats(repo)).resolves.toEqual({
			additions: 2,
			deletions: 0,
		});
	});

	it("builds pull request context from origin's base branch, not a stale local one", async () => {
		const upstream = initRepo();
		commitFile(upstream, "base.txt", "base\n", "initial");
		const remote = tempDir();
		git(remote, ["init", "--bare", "-b", "main"]);
		git(upstream, ["remote", "add", "origin", remote]);
		git(upstream, ["push", "origin", "main"]);

		const clone = tempDir();
		git(clone, ["clone", remote, "."]);
		git(clone, ["config", "user.email", "git-plugin@example.com"]);
		git(clone, ["config", "user.name", "Git Plugin Test"]);
		git(clone, ["config", "commit.gpgsign", "false"]);

		commitFile(upstream, ".github/pull_request_template.md", "## Problem\n", "Merged elsewhere");
		git(upstream, ["push", "origin", "main"]);
		git(clone, ["fetch", "origin"]);
		git(clone, ["checkout", "-b", "feature", "origin/main"]);
		commitFile(clone, "feature.txt", "feature\n", "Add feature");

		const context = await service(clone).pullRequestContext(clone, "main");

		expect(context.commitSummary).toContain("Add feature");
		expect(context.commitSummary).not.toContain("Merged elsewhere");
		expect(context.pullRequestTemplate).toBe("## Problem");
	});

	describe("committed diff of a worktree created while local main is stale", () => {
		async function staleCloneWorktree() {
			const upstream = initRepo();
			commitFile(upstream, "base.txt", "base\n", "initial");
			const remote = tempDir();
			git(remote, ["init", "--bare", "-b", "main"]);
			git(upstream, ["remote", "add", "origin", remote]);
			git(upstream, ["push", "origin", "main"]);

			const clone = tempDir();
			git(clone, ["clone", remote, "."]);
			git(clone, ["config", "user.email", "git-plugin@example.com"]);
			git(clone, ["config", "user.name", "Git Plugin Test"]);
			git(clone, ["config", "commit.gpgsign", "false"]);

			// Upstream moves on; the clone's local main is never pulled.
			commitFile(upstream, "upstream-1.txt", "one\n", "Upstream one");
			commitFile(upstream, "upstream-2.txt", "two\n", "Upstream two");
			git(upstream, ["push", "origin", "main"]);

			const gitService = service(clone);
			const worktree = await gitService.createWorktree({
				workingDirectory: clone,
				baseBranch: "main",
			});
			return { gitService, worktree };
		}

		async function committedPatch(gitService: GitService, cwd: string) {
			const patch = await gitService.createPatch({ cwd, mode: "committed" });
			if (patch === null) throw new Error("not a repository");
			const text = fs.readFileSync(patch.patchPath, "utf-8");
			await gitService.releasePatch(patch.patchPath);
			return { text, baseRef: patch.baseRef };
		}

		it("compares against the fetched origin/main, not the stale local main", async () => {
			const { gitService, worktree } = await staleCloneWorktree();
			expect(worktree.baseRef).toBe("origin/main");

			await expect(committedPatch(gitService, worktree.directory)).resolves.toEqual({
				text: "",
				baseRef: "origin/main",
			});

			commitFile(worktree.directory, "mine.txt", "mine\n", "My change");
			const after = await committedPatch(gitService, worktree.directory);
			expect(after.text).toContain("mine.txt");
			expect(after.text).not.toContain("upstream-");
		});

		it("still compares against origin/main when the recorded base is missing", async () => {
			const { gitService, worktree } = await staleCloneWorktree();
			git(worktree.directory, [
				"config",
				"--unset",
				`branch.${worktree.branch}.kilo-merge-base-ref`,
			]);

			commitFile(worktree.directory, "mine.txt", "mine\n", "My change");
			const after = await committedPatch(gitService, worktree.directory);
			expect(after.baseRef).toBe("origin/main");
			expect(after.text).toContain("mine.txt");
			expect(after.text).not.toContain("upstream-");
		});
	});

	it("truncates an oversized pull request diff instead of failing", async () => {
		const repo = initRepo();
		commitFile(repo, "base.txt", "base\n", "initial");
		git(repo, ["checkout", "-b", "feature"]);
		commitFile(repo, "large.txt", `${"x".repeat(100)}\n`.repeat(5_000), "Add large file");

		const context = await service(repo).pullRequestContext(repo, "main");

		expect(context.diffPatch.length).toBeLessThan(61_000);
		expect(context.diffPatch.endsWith("[truncated]")).toBe(true);
	});

	it("maps checking out a branch already checked out in another worktree", async () => {
		const repo = initRepo();
		commitFile(repo, "base.txt", "base\n", "initial");
		const worktreeDirectory = path.join(tempDir(), "wt");
		git(repo, ["worktree", "add", "-b", "feature", worktreeDirectory]);

		await expect(service(repo, worktreeDirectory).checkout(repo, "feature")).rejects.toMatchObject({
			name: "KernelError",
			code: "BUSINESS",
			message: "This branch is already checked out in another worktree.",
		});
	});
});
