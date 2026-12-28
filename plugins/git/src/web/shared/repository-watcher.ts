import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";

import { onRepositoryChanges, type FileChangeSource } from "../../shared/repository-changes";
import type { RepositoryQueryMethod } from "./repository-queries";

const METHODS: readonly RepositoryQueryMethod[] = ["branches", "repositoryType", "worktrees"];

/**
 * Keeps a window's cached repository reads current from kilo.work-sessions'
 * file changes: any `.git` change refreshes them for every directory, since a
 * worktree's HEAD, refs and index live in the main repository's `.git`.
 *
 * Refreshes are single-flight per query: a superseded call cannot be
 * aborted and keeps its git processes running in main, so an in-flight
 * query is never restarted. It is recorded instead and refetched exactly
 * once when its fetch settles, successfully or not (driven by the query
 * cache, not a timer), so a change that lands mid-fetch is still picked up.
 */
export function watchRepositoryQueries(files: FileChangeSource, queries: QueryClient): () => void {
	const trailing = new Set<string>();

	const stopTrailing = queries.getQueryCache().subscribe((event) => {
		const { queryHash } = event.query;
		if (!trailing.has(queryHash)) return;
		if (event.type === "removed") {
			trailing.delete(queryHash);
			return;
		}
		if (event.query.state.fetchStatus !== "idle") return;
		trailing.delete(queryHash);
		void queries.invalidateQueries(
			{ queryKey: event.query.queryKey, exact: true },
			{ cancelRefetch: false },
		);
	});

	const isFetching = (query: Query) => query.state.fetchStatus === "fetching";
	function refreshSingleFlight(queryKey: QueryKey) {
		for (const query of queries.getQueryCache().findAll({ queryKey, predicate: isFetching })) {
			trailing.add(query.queryHash);
		}
		void queries.invalidateQueries(
			{ queryKey, predicate: (query) => !isFetching(query) },
			{ cancelRefetch: false },
		);
	}

	const stopChanges = onRepositoryChanges(files, ({ gitPaths }) => {
		if (gitPaths.length === 0) return;
		for (const method of METHODS) refreshSingleFlight(["git", method]);
	});

	return () => {
		stopChanges();
		stopTrailing();
	};
}
