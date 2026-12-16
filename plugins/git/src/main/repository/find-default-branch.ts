import type { GitBranch } from "../../contracts/models";

/**
 * Locate the default branch among the visible branches, the same way
 * GitHub Desktop does (`app/src/lib/find-default-branch.ts`, minus the
 * fork/upstream model): the remote HEAD name — or, when absent, the
 * `init.defaultBranch` global config, and finally the literal `main` —
 * decides which branch is the default; a local branch tracking
 * `origin/<remoteHead>` wins (preferring one also named like the
 * default), then a local branch named like the default, then the remote
 * branch itself. The remote is always `origin` here — this plugin has no
 * fork or multi-remote model, matching Desktop's `DefaultRemoteName`.
 *
 * Returns the branch's contract `name` (a remote hit is e.g.
 * `origin/main`), or `undefined` when nothing matches.
 */
function findDefaultBranchObject(
	branches: ReadonlyArray<GitBranch>,
	remoteHead: string | null,
	configuredDefault: string | null,
): GitBranch | undefined {
	const defaultBranchName = remoteHead ?? configuredDefault ?? "main";
	const remoteRef = remoteHead !== null ? `origin/${remoteHead}` : undefined;

	let localHit: GitBranch | undefined;
	let localTrackingHit: GitBranch | undefined;
	let remoteHit: GitBranch | undefined;

	for (const branch of branches) {
		if (branch.kind === "local") {
			if (branch.name === defaultBranchName) {
				localHit = branch;
			}

			if (remoteRef !== undefined && branch.upstream === remoteRef) {
				// Give preference to local branches that target the remote
				// default branch that also match the name. In other words, if
				// there are two local branches which both track the origin
				// default branch we'll prefer a branch which is also named the
				// same as the default branch name.
				if (localTrackingHit === undefined || branch.name === defaultBranchName) {
					localTrackingHit = branch;
				}
			}
		} else if (remoteRef !== undefined && branch.name === remoteRef) {
			remoteHit = branch;
		}
	}

	// When determining what the default branch is we give priority to local
	// branches tracking the default branch of the remote (think origin), then
	// we consider local branches that are named the same as the default
	// branch, and finally we look for the remote branch representing the
	// default branch.
	return localTrackingHit ?? localHit ?? remoteHit;
}

export function findDefaultBranch(
	branches: ReadonlyArray<GitBranch>,
	remoteHead: string | null,
	configuredDefault: string | null,
): string | undefined {
	return findDefaultBranchObject(branches, remoteHead, configuredDefault)?.name;
}

export interface ResolvedCommittedDiffBase {
	/** Full git refname (`refs/heads/...` or `refs/remotes/...`) to avoid tag/branch ambiguity. */
	readonly fullRef: string;
	/** Short display name shown in the Changes pane (`main`, `origin/main`, …). */
	readonly displayName: string;
	/** Commit SHA of the resolved base ref at resolution time (for cache revalidation). */
	readonly tipSha: string;
}

/**
 * Resolve the comparison base branch for Committed diff mode when no base
 * was recorded at worktree creation.
 *
 * Finds the default branch with GitHub Desktop's `findDefaultBranch` plus
 * GitButler's defensive fallbacks (retry `main`/`master`; the sole local
 * branch of a remote-less repository), then — unlike Desktop — swaps a
 * local hit for its remote-tracking ref (configured upstream, else
 * `origin/<name>`) whenever one exists. Kilo worktrees branch from a freshly
 * fetched remote ref (as in t3code), so a stale local default branch would
 * otherwise drag unrelated upstream commits into the diff; this also keeps
 * unpushed commits visible when checked out on the default branch itself.
 *
 * Expects the full (unfiltered) branch list so remote-tracking refs are present.
 */
export function resolveCommittedDiffBase(
	branches: ReadonlyArray<GitBranch>,
	remoteHead: string | null,
	configuredDefault: string | null,
): ResolvedCommittedDiffBase | null {
	let candidate = findDefaultBranchObject(branches, remoteHead, configuredDefault);
	if (candidate === undefined) {
		// When origin/HEAD is unset or dangling, `findDefaultBranch` may miss
		// `origin/*` refs or probe only `configuredDefault ?? "main"`. Retry
		// across both local and `origin/*` refs for `configuredDefault` (if set),
		// `main`, and `master`.
		const fallbacks = configuredDefault
			? [configuredDefault, "main", "master"]
			: ["main", "master"];
		for (const fallback of fallbacks) {
			candidate = findDefaultBranchObject(branches, fallback, fallback);
			if (candidate !== undefined) break;
		}
	}
	if (candidate === undefined) {
		const hasRemotes = branches.some((branch) => branch.kind === "remote");
		const locals = branches.filter((branch) => branch.kind === "local");
		if (!hasRemotes && locals.length === 1 && locals[0] !== undefined) {
			candidate = locals[0];
		}
	}
	if (candidate === undefined) {
		return null;
	}

	if (candidate.kind === "local") {
		const upstreamBranch =
			(candidate.upstream !== null
				? branches.find((branch) => branch.kind === "remote" && branch.name === candidate.upstream)
				: undefined) ??
			branches.find(
				(branch) => branch.kind === "remote" && branch.name === `origin/${candidate.name}`,
			);
		if (upstreamBranch !== undefined) {
			return {
				fullRef: upstreamBranch.ref,
				displayName: upstreamBranch.name,
				tipSha: upstreamBranch.tip.sha,
			};
		}
	}

	return { fullRef: candidate.ref, displayName: candidate.name, tipSha: candidate.tip.sha };
}
