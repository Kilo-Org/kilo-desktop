import type { DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import {
	AutoArchiveRule,
	Workspaces,
	type WorkSession,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { PullRequests } from "../../contracts";
import {
	archiveWhenPullRequest,
	keepUntilLookedUp,
	keepWithPullRequest,
	workSessionPullRequest,
} from "./rules";

/**
 * kilo.git's `kilo.work-sessions/auto-archive-rule` contributions, from each
 * work session's pull request (`kilo.git/pull-requests`, its directory: its
 * copy, else its workspace's primary folder):
 *
 * - `pull-request-closed` (always on) and `pull-request-merged` archive once
 *   the pull request closed or merged after the person last worked in the
 *   work session;
 * - `pull-request-keep` keeps work sessions whose pull request is still open
 *   from the inactivity rule;
 * - `pull-request-pending` (always on) keeps a work session whose directory
 *   has not been looked up yet.
 *
 * Every pull request change asks kilo.work-sessions to check again.
 * Activated after `kilo.git/pull-requests` is provided.
 */
export function activateAutoArchiveRules(sdk: PluginSdk): void {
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
	const directoryOf = (workSession: WorkSession): string | null => {
		if (workSession.directory) return workSession.directory;
		const workspace = workspaces
			?.getState()
			.workspaces.find((candidate) => candidate.id === workSession.workspaceId);
		return workspace?.folders.find((folder) => folder.isPrimary)?.path ?? null;
	};
	const pullRequestOf = (workSession: WorkSession) =>
		workSessionPullRequest(pullRequests.getState(), workSession, directoryOf(workSession));

	const subscribe = (listener: () => void) => pullRequests.subscribe(() => listener());

	sdk.extensions.implement(AutoArchiveRule, "pull-request-closed", {
		evaluate: ({ workSession, userActivityAt }) =>
			archiveWhenPullRequest("closed", pullRequestOf(workSession), userActivityAt),
		subscribe,
	});
	sdk.extensions.implement(AutoArchiveRule, "pull-request-merged", {
		evaluate: ({ workSession, userActivityAt }) =>
			archiveWhenPullRequest("merged", pullRequestOf(workSession), userActivityAt),
		subscribe,
	});
	sdk.extensions.implement(AutoArchiveRule, "pull-request-keep", {
		evaluate: ({ workSession }) => keepWithPullRequest(pullRequestOf(workSession)),
		subscribe,
	});
	sdk.extensions.implement(AutoArchiveRule, "pull-request-pending", {
		evaluate: ({ workSession }) =>
			keepUntilLookedUp(pullRequests.getState(), directoryOf(workSession)),
		subscribe,
	});
}
