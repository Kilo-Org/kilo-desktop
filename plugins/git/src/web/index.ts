import { definePlugin } from "@kilo-desktop/kernel";

import { activateActions } from "./actions";
import { activateBranches } from "./branches";
import { activateChanges } from "./changes";
import { activateClone } from "./clone";
import { activatePullRequests } from "./pull-requests";
import { activateWorktreeCleanupSettings } from "./worktree-cleanup";
import type { GitWindow } from "./shared/git-window";
import { createGitQueryClient } from "./shared/repository-queries";

/**
 * kilo.git's window entry, composed from areas that share one cache of
 * repository reads, kept current from kilo.work-sessions' file changes and
 * worktree branch renames: the Changes pane and Open Changes (`changes`), the
 * branch under a chat's composer and on the New Session page (`branches`),
 * the open work session's commit / push / pull request actions and their
 * commands (`actions`), and work sessions' pull requests — row badge, hover
 * details, the session list's filter facet — with the directories this window
 * shows reported to `kilo.git/pull-requests` (`pull-requests`), and the
 * GitHub repository and Git URL sources of the New workspace dialog (`clone`).
 */
export const gitWebEntry = definePlugin({
	register(sdk) {
		const window: GitWindow = { queries: createGitQueryClient() };
		sdk.onDispose(() => window.queries.clear());
		activateChanges(sdk, window);
		activateBranches(sdk, window);
		activateActions(sdk, window);
		activatePullRequests(sdk, window);
		activateClone(sdk, window);
		activateWorktreeCleanupSettings(sdk);
	},
});
