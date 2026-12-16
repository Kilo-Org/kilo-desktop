import { describe, expect, it } from "vitest";

import type { GitBranch } from "../../contracts/models";
import { findDefaultBranch, resolveCommittedDiffBase } from "./find-default-branch";

function local(name: string, upstream: string | null = null, sha = "sha"): GitBranch {
	return { name, upstream, tip: { sha }, ref: `refs/heads/${name}`, kind: "local" };
}

function remote(name: string, sha = "sha"): GitBranch {
	return {
		name,
		upstream: null,
		tip: { sha },
		ref: `refs/remotes/${name}`,
		kind: "remote",
	};
}

describe("findDefaultBranch", () => {
	it("prefers a local branch tracking the remote HEAD", () => {
		const branches = [local("main", "origin/main"), remote("origin/main")];

		expect(findDefaultBranch(branches, "main", null)).toBe("main");
	});

	it("prefers the tracking local also named like the default when two locals track the remote HEAD", () => {
		const branches = [local("develop", "origin/main"), local("main", "origin/main")];

		expect(findDefaultBranch(branches, "main", null)).toBe("main");
	});

	it("falls back to a local branch named like the default", () => {
		const branches = [local("main"), local("feature")];

		expect(findDefaultBranch(branches, "main", null)).toBe("main");
	});

	it("falls back to the remote branch itself", () => {
		const branches = [local("feature"), remote("origin/main")];

		expect(findDefaultBranch(branches, "main", null)).toBe("origin/main");
	});

	it("uses the configured default when the remote HEAD is absent", () => {
		const branches = [local("trunk"), local("main")];

		expect(findDefaultBranch(branches, null, "trunk")).toBe("trunk");
	});

	it("falls back to main when neither remote HEAD nor config resolve", () => {
		const branches = [local("master"), local("main")];

		expect(findDefaultBranch(branches, null, null)).toBe("main");
	});

	it("resolves undefined when no branch matches the detected name", () => {
		const branches = [local("feature")];

		expect(findDefaultBranch(branches, "main", null)).toBe(undefined);
	});
});

describe("resolveCommittedDiffBase", () => {
	it("prefers the default branch's remote-tracking ref over a possibly stale local branch", () => {
		// Kilo worktrees branch from a freshly fetched origin/main; a stale local
		// main would pull unrelated upstream commits into the Committed diff.
		const branches = [
			local("main", "origin/main", "stale"),
			remote("origin/main", "fresh"),
			local("feature"),
		];

		expect(resolveCommittedDiffBase(branches, "main", null)).toEqual({
			fullRef: "refs/remotes/origin/main",
			displayName: "origin/main",
			tipSha: "fresh",
		});
	});

	it("falls back to origin/<branch> when the local default branch has no upstream configured", () => {
		const branches = [
			local("main", null, "stale"),
			remote("origin/main", "fresh"),
			local("feature"),
		];

		expect(resolveCommittedDiffBase(branches, "main", null)).toEqual({
			fullRef: "refs/remotes/origin/main",
			displayName: "origin/main",
			tipSha: "fresh",
		});
	});

	it("resolves a differently named local tracking hit to its upstream", () => {
		const branches = [local("develop", "origin/main", "stale"), remote("origin/main", "fresh")];

		expect(resolveCommittedDiffBase(branches, "main", null)).toEqual({
			fullRef: "refs/remotes/origin/main",
			displayName: "origin/main",
			tipSha: "fresh",
		});
	});

	it("preserves the remote branch kind even when a local branch is literally named origin/main", () => {
		const branches = [local("origin/main"), remote("origin/main"), local("feature")];

		expect(resolveCommittedDiffBase(branches, "main", null)).toEqual({
			fullRef: "refs/remotes/origin/main",
			displayName: "origin/main",
			tipSha: "sha",
		});
	});

	it("stays on the local default branch without an upstream or origin ref", () => {
		const branches = [local("main")];

		expect(resolveCommittedDiffBase(branches, null, null)).toEqual({
			fullRef: "refs/heads/main",
			displayName: "main",
			tipSha: "sha",
		});
	});

	it("falls back to master when origin/HEAD and main are absent", () => {
		const branches = [local("master"), local("feature")];

		expect(resolveCommittedDiffBase(branches, null, null)).toEqual({
			fullRef: "refs/heads/master",
			displayName: "master",
			tipSha: "sha",
		});
	});

	it("matches origin/main when origin/HEAD is unset and local main is absent", () => {
		const branches = [remote("origin/main"), local("feature")];

		expect(resolveCommittedDiffBase(branches, null, null)).toEqual({
			fullRef: "refs/remotes/origin/main",
			displayName: "origin/main",
			tipSha: "sha",
		});
	});

	it("falls back to main when origin/HEAD is unset and global init.defaultBranch differs", () => {
		const branches = [local("main"), local("feature")];

		expect(resolveCommittedDiffBase(branches, null, "develop")).toEqual({
			fullRef: "refs/heads/main",
			displayName: "main",
			tipSha: "sha",
		});
	});

	it("falls back to main when origin/HEAD is dangling after a remote default rename", () => {
		const branches = [remote("origin/main"), local("feature")];

		expect(resolveCommittedDiffBase(branches, "master", null)).toEqual({
			fullRef: "refs/remotes/origin/main",
			displayName: "origin/main",
			tipSha: "sha",
		});
	});

	it("falls back to the sole local branch in a remote-less repository", () => {
		const branches = [local("trunk")];

		expect(resolveCommittedDiffBase(branches, null, null)).toEqual({
			fullRef: "refs/heads/trunk",
			displayName: "trunk",
			tipSha: "sha",
		});
	});

	it("returns null when no default branch can be determined among multiple local branches", () => {
		const branches = [local("trunk"), local("feature")];

		expect(resolveCommittedDiffBase(branches, null, null)).toBeNull();
	});
});
