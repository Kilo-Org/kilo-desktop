import type {
	SessionCleanupVerdict,
	WorkSession,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	sharesCheckout,
	workSessionPullRequestEntry,
	type PullRequest,
	type PullRequestsState,
} from "../../contracts";

/**
 * The pull request that keeps a work session: its own, whatever branch a copy
 * was stamped with. In a shared checkout where the work session hasn't been
 * seen working yet (one from before branches were recorded), whose pull
 * request is checked out is unknown, so it errs on keeping.
 */
export function keepingPullRequest(
	state: PullRequestsState,
	workSession: WorkSession,
	directory: string | null,
): PullRequest | null {
	const entry =
		directory && isBranchUnseen(state, workSession)
			? state.byDirectory[directory]
			: workSessionPullRequestEntry(state, workSession, directory);
	return entry?.snapshot.pullRequest ?? null;
}

/**
 * The pull request whose end may clean the work session up. A work session on
 * a branch of its own (a copy) takes it only for that branch, so one it merely
 * checked out can't end it. One in a shared checkout takes it only for the
 * branch it last worked on, so another work session's can't either; while that
 * branch is unknown there is none. Lookups already prefer an open pull request
 * and never attribute a closed one on the default branch.
 */
export function endingPullRequest(
	state: PullRequestsState,
	workSession: WorkSession,
	directory: string | null,
): PullRequest | null {
	const pullRequest =
		workSessionPullRequestEntry(state, workSession, directory)?.snapshot.pullRequest ?? null;
	if (!pullRequest || !workSession.branch) return pullRequest;
	return pullRequest.headBranch === workSession.branch ? pullRequest : null;
}

function isBranchUnseen(state: PullRequestsState, workSession: WorkSession): boolean {
	return sharesCheckout(workSession) && state.sessionBranches[workSession.id] === undefined;
}

/** When the pull request merged (or closed, for `closed`), in ms; null when unknown. */
function endedAt(pullRequest: PullRequest, ended: "closed" | "merged"): number | null {
	const value = ended === "merged" ? pullRequest.mergedAt : pullRequest.closedAt;
	const at = Date.parse(value ?? "");
	return Number.isNaN(at) ? null : at;
}

/**
 * Matches a work session whose pull request ended in `ended` after the
 * person last worked in it (its last turn they started, else its creation):
 * a pull request that ended before, or before the work session existed,
 * records finished work rather than an outcome the work session waits for.
 */
export function matchWhenPullRequest(
	ended: "closed" | "merged",
	pullRequest: PullRequest | null,
	userActivityAt: number,
): SessionCleanupVerdict {
	if (pullRequest?.state !== ended) return null;
	const at = endedAt(pullRequest, ended);
	if (at === null || at < userActivityAt) return null;
	return { verdict: "match", reason: `pull-request:${pullRequest.url}:${ended}` };
}

/**
 * Keeps a work session whose pull request is still open (or a draft) from
 * the inactivity rule. A merged or closed one keeps nothing, since any `keep`
 * outweighs every `match` and the pull request rules must still apply.
 */
export function keepWithPullRequest(pullRequest: PullRequest | null): SessionCleanupVerdict {
	return pullRequest?.state === "open" ? { verdict: "keep" } : null;
}

/**
 * Keeps a work session whose pull request has not been looked up yet while
 * lookups can still succeed, so a pull request not yet known is never taken
 * for none. Without a usable GitHub CLI there is nothing to wait for, nor in a
 * shared checkout for a work session only seen on the default branch.
 */
export function keepUntilLookedUp(
	state: PullRequestsState,
	workSession: WorkSession,
	directory: string | null,
): SessionCleanupVerdict {
	if (!directory) return null;
	if (sharesCheckout(workSession) && state.sessionBranches[workSession.id] === null) return null;
	const entry = isBranchUnseen(state, workSession)
		? state.byDirectory[directory]
		: workSessionPullRequestEntry(state, workSession, directory);
	if (entry) return null;
	const status = state.githubStatus?.status;
	return status === undefined || status === "ready" ? { verdict: "keep" } : null;
}
