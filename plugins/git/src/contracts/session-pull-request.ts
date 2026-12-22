import type { WorkSession } from "@kilo-desktop/plugin-work-sessions/contracts";

import type { PullRequestEntry, PullRequestsState } from "./index";

/** The key of a branch's lookup in `kilo.git/pull-requests`' `byBranch`. */
export function branchEntryKey(directory: string, branch: string): string {
	return JSON.stringify([directory, branch]);
}

/**
 * Whether a work session runs in a checkout it shares (its workspace's folder)
 * rather than on a branch of its own, so the checked-out branch says nothing
 * about which branch is the work session's.
 */
export function sharesCheckout(workSession: Pick<WorkSession, "branch">): boolean {
	return workSession.branch === null;
}

/**
 * The lookup of a work session's pull request, for everything that shows or
 * acts on it. A copy's is whatever its directory has checked out: the stamped
 * branch goes stale once the copy checks out another, such as an existing
 * pull request's head. A shared checkout's branch may be another work
 * session's, so there it is the branch the work session last worked on
 * (`sessionBranches`), from the newer of that branch's own lookup and the
 * checkout's while it has the branch checked out; none while that is unknown.
 */
export function workSessionPullRequestEntry(
	state: Pick<PullRequestsState, "byDirectory" | "byBranch" | "sessionBranches">,
	workSession: Pick<WorkSession, "id" | "branch">,
	directory: string | null,
): PullRequestEntry | undefined {
	if (!directory) return undefined;
	const checkout = state.byDirectory[directory];
	if (!sharesCheckout(workSession)) return checkout;
	const branch = state.sessionBranches[workSession.id];
	if (!branch) return undefined;
	const own = state.byBranch[branchEntryKey(directory, branch)];
	if (checkout?.snapshot.branch !== branch) return own;
	return own && own.updatedAt > checkout.updatedAt ? own : checkout;
}
