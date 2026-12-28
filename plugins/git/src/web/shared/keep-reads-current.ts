import type { ContributionContext } from "@kilo-desktop/kernel";
import { FileWatcher } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Repository } from "../../contracts";
import { refetchOnWindowFocus } from "./focus-refetch";
import type { GitWindow } from "./git-window";
import { invalidateRepositoryQueries } from "./repository-queries";
import { watchRepositoryQueries } from "./repository-watcher";

/** Keeps the window's repository reads current from file changes, branch renames and restored worktrees. */
export function keepRepositoryReadsCurrent(ctx: ContributionContext, { queries }: GitWindow): void {
	ctx.onDispose(refetchOnWindowFocus(queries));
	let stopWatching: (() => void) | undefined;
	ctx.onDispose(
		ctx.domainObjects.track(FileWatcher, {
			added: (fileWatcher) => {
				stopWatching = watchRepositoryQueries(fileWatcher, queries);
			},
			removed: () => stopWatching?.(),
		}),
	);
	ctx.onDispose(() => stopWatching?.());
	let stopRepositoryEvents: (() => void) | undefined;
	ctx.onDispose(
		ctx.domainObjects.track(Repository, {
			added: (repository) => {
				const stops = [
					repository.on("worktree-branch-renamed", () => {
						void invalidateRepositoryQueries(queries, ["branches", "status"]);
					}),
					repository.on("worktree-restored", () => {
						void invalidateRepositoryQueries(queries, [
							"repositoryType",
							"branches",
							"status",
							"worktrees",
							"originUrl",
							"workingTreeStats",
						]);
					}),
				];
				stopRepositoryEvents = () => {
					for (const stop of stops) stop();
				};
			},
			removed: () => stopRepositoryEvents?.(),
		}),
	);
	ctx.onDispose(() => stopRepositoryEvents?.());
}
