import type { DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import {
	SessionCleanupRule,
	Workspaces,
	type WorkSession,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	branchEntryKey,
	branchPullRequestEntry,
	PullRequests,
	type PullRequestsState,
} from "../../contracts";
import { workSessionPullRequestDirectory } from "../shared/pull-request-source";
import {
	endingPullRequest,
	keepingPullRequest,
	keepUntilLookedUp,
	keepWithPullRequest,
	matchWhenPullRequest,
} from "./rules";

/**
 * The lookup the rules read for each branch. For a checked-out one that can
 * change as only `updatedAt` advances.
 */
function branchEntries(state: PullRequestsState): PullRequestsState["byBranch"] {
	const entries = { ...state.byBranch };
	for (const [directory, { snapshot }] of Object.entries(state.byDirectory)) {
		if (snapshot.branch === null) continue;
		const key = branchEntryKey(directory, snapshot.branch);
		const read = entries[key] && branchPullRequestEntry(state, directory, snapshot.branch);
		if (read) entries[key] = read;
	}
	return entries;
}

function entriesSignature(entries: PullRequestsState["byDirectory"]): unknown[] {
	return Object.entries(entries)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, entry]) => [
			key,
			entry.snapshot.branch,
			entry.snapshot.pullRequest?.state ?? null,
			entry.snapshot.pullRequest?.headBranch ?? null,
			entry.snapshot.pullRequest?.url ?? null,
			entry.snapshot.pullRequest?.mergedAt ?? null,
			entry.snapshot.pullRequest?.closedAt ?? null,
		]);
}

function relevantPullRequestSignature(state: PullRequestsState): string {
	return JSON.stringify([
		state.githubStatus?.status ?? null,
		entriesSignature(state.byDirectory),
		entriesSignature(branchEntries(state)),
		state.sessionBranches,
	]);
}

/**
 * kilo.git's `kilo.work-sessions/session-cleanup-rule` contributions, from each
 * work session's pull request in `kilo.git/pull-requests`:
 *
 * - `pull-request-merged` and `pull-request-closed` match once the pull
 *   request merged or closed after the person last worked in the work session;
 * - `pull-request-keep` keeps work sessions whose pull request is still open
 *   from the inactivity rule;
 * - `pull-request-pending` (active while `pull-request-keep` is on) keeps a
 *   work session whose pull request has not been looked up yet.
 *
 * Cleaning up needs certainty about whose pull request it is and keeping does
 * not, so the two read it differently (`endingPullRequest`, `keepingPullRequest`).
 *
 * Pull request changes share one subscription and ignore poll ticks where only
 * `updatedAt` advanced, unless that changes which lookup a branch is read from. Activated after `kilo.git/pull-requests` is provided.
 */
export function activateSessionCleanupRules(sdk: PluginSdk): void {
	const pullRequests = sdk.domainObjects.get(PullRequests);
	if (!pullRequests) return;

	let workspaces: DomainObjectHandle<typeof Workspaces> | null = null;
	sdk.domainObjects.track(Workspaces, {
		added: (handle) => {
			workspaces = handle;
		},
		removed: () => {
			workspaces = null;
		},
	});
	const directoryOf = (workSession: WorkSession): string | null =>
		workSessionPullRequestDirectory(workSession, workspaces?.getState().workspaces ?? []);
	const endingOf = (workSession: WorkSession) =>
		endingPullRequest(pullRequests.getState(), workSession, directoryOf(workSession));

	const listeners = new Set<() => void>();
	let stopPullRequests: (() => void) | null = null;
	let lastSignature = relevantPullRequestSignature(pullRequests.getState());
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		if (!stopPullRequests) {
			lastSignature = relevantPullRequestSignature(pullRequests.getState());
			stopPullRequests = pullRequests.subscribe((next) => {
				const signature = relevantPullRequestSignature(next);
				if (signature === lastSignature) return;
				lastSignature = signature;
				for (const notify of listeners) notify();
			});
		}
		return () => {
			listeners.delete(listener);
			if (listeners.size === 0 && stopPullRequests) {
				stopPullRequests();
				stopPullRequests = null;
			}
		};
	};

	sdk.extensions.implement(SessionCleanupRule, "pull-request-closed", {
		evaluate: ({ workSession, userActivityAt }) =>
			matchWhenPullRequest("closed", endingOf(workSession), userActivityAt),
		subscribe,
	});
	sdk.extensions.implement(SessionCleanupRule, "pull-request-merged", {
		evaluate: ({ workSession, userActivityAt }) =>
			matchWhenPullRequest("merged", endingOf(workSession), userActivityAt),
		subscribe,
	});
	sdk.extensions.implement(SessionCleanupRule, "pull-request-keep", {
		evaluate: ({ workSession }) =>
			keepWithPullRequest(
				keepingPullRequest(pullRequests.getState(), workSession, directoryOf(workSession)),
			),
		subscribe,
	});
	sdk.extensions.implement(SessionCleanupRule, "pull-request-pending", {
		evaluate: ({ workSession }) =>
			keepUntilLookedUp(pullRequests.getState(), workSession, directoryOf(workSession)),
		subscribe,
	});
}
