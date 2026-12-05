import { useEffect, useRef, useState } from "react";

import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import { FILE_SEARCH_DEFAULT_LIMIT } from "../../contracts/models.js";
import { documentsUnavailable, type DocumentsHandle } from "../documents.js";
import {
	ancestorDirectories,
	mergeTreePaths,
	normalizeDirectoryKey,
	pruneVanishedDirectories,
} from "./tree-reconciliation.js";

const DIRECTORY_STALE_TIME_MS = 30_000;
const DIRECTORY_GC_TIME_MS = 5 * 60_000;
const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_STALE_TIME_MS = 10_000;
const WATCHER_SEARCH_REFRESH_THROTTLE_MS = 2_000;
const MAX_CONCURRENT_DIRECTORY_LOADS = 4;

let activeDirectoryLoads = 0;
const waitingDirectoryLoads: (() => void)[] = [];

function runBoundedDirectoryLoad<T>(task: () => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const start = () => {
			activeDirectoryLoads += 1;
			task().then(
				(value) => {
					activeDirectoryLoads -= 1;
					waitingDirectoryLoads.shift()?.();
					resolve(value);
				},
				(error: unknown) => {
					activeDirectoryLoads -= 1;
					waitingDirectoryLoads.shift()?.();
					reject(error);
				},
			);
		};
		if (activeDirectoryLoads < MAX_CONCURRENT_DIRECTORY_LOADS) {
			start();
		} else {
			waitingDirectoryLoads.push(start);
		}
	});
}

export function filesDirectoryPrefixKey(workspaceDirectory: string) {
	return ["kilo.files", "directory", workspaceDirectory] as const;
}

export function filesDirectoryQueryKey(workspaceDirectory: string, directoryPath: string) {
	return ["kilo.files", "directory", workspaceDirectory, directoryPath] as const;
}

export function filesSearchQueryKey(workspaceDirectory: string, query: string, epoch: number) {
	return ["kilo.files", "search", workspaceDirectory, query, epoch] as const;
}

export interface DirectoryLoadError {
	readonly directoryPath: string;
	readonly message: string;
}

export interface DirectoryTreeState {
	/** Merged, sorted paths from all currently loaded directories (plus search matches when searching). */
	readonly paths: readonly string[];
	/** Workspace-relative paths marked gitignored by loaded directory listings. */
	readonly ignoredPaths: readonly string[];
	/** Non-root directory keys currently waiting on their initial listing. */
	readonly loadingDirectories: readonly string[];
	/** True while the workspace root directory is loading for the first time. */
	readonly rootLoading: boolean;
	/** Root directory load error, if the root failed to list. */
	readonly rootError: string | null;
	/** Non-root subdirectory error, if an expanded folder failed to list. */
	readonly directoryError: DirectoryLoadError | null;
	/** Search error message, if the active server-side search failed. */
	readonly searchError: string | null;
	/** True when main reported more search matches beyond the result limit. */
	readonly searchTruncated: boolean;
	/** True when an active search completed with zero matching paths. */
	readonly searchEmpty: boolean;
	/** Synchronizes the set of currently expanded directories (with or without trailing `/`). */
	readonly syncExpandedDirectories: (directoryPaths: readonly string[]) => void;
	/** Requests lazy loading for all ancestor directories of a workspace-relative path. */
	readonly loadAncestors: (relativePath: string) => void;
	/** Updates loaded/cached directory state after an inline folder rename completes on disk. */
	readonly onFolderRenamed: (
		sourcePath: string,
		destinationPath: string,
		expanded: boolean,
	) => Promise<void>;
	/** Retries a failed subdirectory load. */
	readonly retryDirectory: (directoryPath: string) => Promise<void>;
	/** Retries the active search query. */
	readonly retrySearch: () => Promise<void>;
	/** Refetches every active directory and busts any cached search index. */
	readonly refresh: () => Promise<void>;
	/** Marks the server search index stale (called on watcher structural changes or mutations). */
	readonly markSearchStale: (options?: { readonly immediate?: boolean }) => void;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((item, index) => item === right[index]);
}

function parentDirectoryKey(directoryKey: string): string {
	const slash = directoryKey.lastIndexOf("/");
	return slash === -1 ? "" : directoryKey.slice(0, slash);
}

export function useDirectoryTree({
	documents,
	workspaceDirectory,
	enabled,
	searchQuery,
}: {
	readonly documents: DocumentsHandle | null | undefined;
	readonly workspaceDirectory: string | undefined;
	readonly enabled: boolean;
	readonly searchQuery: string;
}): DirectoryTreeState {
	const queryClient = useQueryClient();
	const [loadedDirectories, setLoadedDirectories] = useState<readonly string[]>([""]);
	const [expandedDirectories, setExpandedDirectories] = useState<readonly string[]>([]);
	const [ancestorDirectoriesState, setAncestorDirectoriesState] = useState<readonly string[]>([]);
	const [debouncedSearch, setDebouncedSearch] = useState("");
	const [searchEpoch, setSearchEpoch] = useState(0);
	const needsServerRefreshRef = useRef(false);
	const lastWatcherBumpAtRef = useRef(0);
	const watcherThrottleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const trimmedQuery = searchQuery.trim();
	const searching = trimmedQuery.length > 0;
	const searchingRef = useLatestRef(searching);

	// Reset debounced search immediately when input clears so the next keystroke
	// cannot flash or query the previously cleared term during the debounce window.
	if (!searching && debouncedSearch !== "") {
		setDebouncedSearch("");
	}

	useEffect(() => {
		if (!searching) {
			if (watcherThrottleTimerRef.current !== null) {
				clearTimeout(watcherThrottleTimerRef.current);
				watcherThrottleTimerRef.current = null;
			}
			return;
		}
		const timer = setTimeout(() => {
			if (needsServerRefreshRef.current) {
				setSearchEpoch((epoch) => epoch + 1);
			}
			setDebouncedSearch(trimmedQuery);
		}, SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [searching, trimmedQuery]);

	useEffect(
		() => () => {
			if (watcherThrottleTimerRef.current !== null) {
				clearTimeout(watcherThrottleTimerRef.current);
				watcherThrottleTimerRef.current = null;
			}
		},
		[],
	);

	const activeSearchQuery = searching ? debouncedSearch : "";
	const activeDirectorySet = new Set<string>([
		"",
		...expandedDirectories,
		...ancestorDirectoriesState,
	]);

	const combined = useQueries({
		queries: loadedDirectories.map((directoryPath) => {
			const isActive = activeDirectorySet.has(directoryPath);
			return {
				queryKey: filesDirectoryQueryKey(workspaceDirectory ?? "", directoryPath),
				enabled: enabled && Boolean(workspaceDirectory) && isActive,
				staleTime: DIRECTORY_STALE_TIME_MS,
				gcTime: DIRECTORY_GC_TIME_MS,
				refetchOnMount: isActive ? ("always" as const) : false,
				refetchOnWindowFocus: isActive ? ("always" as const) : false,
				queryFn: () => {
					if (!documents) documentsUnavailable();
					return runBoundedDirectoryLoad(() =>
						documents.methods.listDirectory({
							workspaceDirectory: workspaceDirectory!,
							directoryPath,
						}),
					);
				},
			};
		}),
		combine: (results) => {
			const rawListings = new Map<string, readonly string[]>();
			const rawIgnored = new Map<string, readonly string[]>();
			for (const [index, directoryPath] of loadedDirectories.entries()) {
				const result = results[index];
				if (!result?.data) continue;
				rawListings.set(directoryPath, result.data.paths);
				if (result.data.ignoredPaths && result.data.ignoredPaths.length > 0) {
					rawIgnored.set(directoryPath, result.data.ignoredPaths);
				}
			}

			const survivingList = pruneVanishedDirectories(loadedDirectories, rawListings);
			const surviving = new Set(survivingList);
			const vanishedDirectories = loadedDirectories.filter((dir) => !surviving.has(dir));

			const activeListings = new Map<string, readonly string[]>();
			const ignoredSet = new Set<string>();
			const loadingDirectories: string[] = [];
			let directoryError: DirectoryLoadError | null = null;

			for (const [index, directoryPath] of loadedDirectories.entries()) {
				if (!surviving.has(directoryPath)) continue;
				const result = results[index];
				if (!result) continue;
				if (directoryPath !== "" && activeDirectorySet.has(directoryPath) && result.isPending) {
					loadingDirectories.push(directoryPath);
				}
				if (result.data) {
					activeListings.set(directoryPath, result.data.paths);
					const ignored = rawIgnored.get(directoryPath);
					if (ignored) {
						for (const entry of ignored) ignoredSet.add(entry);
					}
				} else if (directoryPath !== "" && result.error && !directoryError) {
					directoryError = { directoryPath, message: errorText(result.error) };
				}
			}

			const rootQuery = results[0];
			return {
				directoryPaths: mergeTreePaths(activeListings),
				ignoredPaths: [...ignoredSet].sort((a, b) => a.localeCompare(b)),
				loadingDirectories,
				vanishedDirectories,
				rootPending: Boolean(rootQuery?.isPending),
				rootError: rootQuery?.error ? errorText(rootQuery.error) : null,
				directoryError,
			};
		},
	});

	if (combined.vanishedDirectories.length > 0) {
		const vanishedSet = new Set(combined.vanishedDirectories);
		setLoadedDirectories((current) => {
			const next = current.filter((dir) => !vanishedSet.has(dir));
			return next.length === current.length ? current : next;
		});
		setExpandedDirectories((current) => {
			const next = current.filter((dir) => !vanishedSet.has(dir));
			return next.length === current.length ? current : next;
		});
		setAncestorDirectoriesState((current) => {
			const next = current.filter((dir) => !vanishedSet.has(dir));
			return next.length === current.length ? current : next;
		});
	}

	const prevLoadedDirectoriesRef = useRef<readonly string[]>(loadedDirectories);
	useEffect(() => {
		const currentSet = new Set(loadedDirectories);
		const removed = prevLoadedDirectoriesRef.current.filter((dir) => !currentSet.has(dir));
		prevLoadedDirectoriesRef.current = loadedDirectories;
		if (!workspaceDirectory || removed.length === 0) return;
		for (const dir of removed) {
			queryClient.removeQueries({
				queryKey: filesDirectoryQueryKey(workspaceDirectory, dir),
				exact: true,
			});
		}
	}, [loadedDirectories, queryClient, workspaceDirectory]);

	const searchResult = useQuery({
		queryKey: filesSearchQueryKey(workspaceDirectory ?? "", activeSearchQuery, searchEpoch),
		enabled: enabled && Boolean(workspaceDirectory) && activeSearchQuery.length > 0,
		staleTime: SEARCH_STALE_TIME_MS,
		gcTime: DIRECTORY_GC_TIME_MS,
		placeholderData: keepPreviousData,
		queryFn: () => {
			if (!documents) documentsUnavailable();
			const refresh = needsServerRefreshRef.current;
			needsServerRefreshRef.current = false;
			return documents.methods.search({
				workspaceDirectory: workspaceDirectory!,
				query: activeSearchQuery,
				limit: FILE_SEARCH_DEFAULT_LIMIT,
				...(refresh ? { refresh: true } : {}),
			});
		},
	});

	const rootLoading = Boolean(enabled && workspaceDirectory && combined.rootPending);
	const searchMatches = searching ? searchResult.data?.paths : undefined;
	const paths =
		searchMatches && searchMatches.length > 0
			? mergeTreePaths(new Map([["", combined.directoryPaths]]), searchMatches)
			: combined.directoryPaths;
	const searchPending =
		searching && (activeSearchQuery !== trimmedQuery || searchResult.isFetching);
	const searchError = searching && searchResult.error ? errorText(searchResult.error) : null;
	const searchTruncated = Boolean(
		searching && !searchPending && !searchError && searchResult.data?.truncated,
	);
	const searchEmpty = Boolean(
		searching &&
		!searchPending &&
		!searchError &&
		searchResult.isSuccess &&
		(searchResult.data?.paths.length ?? 0) === 0,
	);

	const syncExpandedDirectories = (directoryPaths: readonly string[]) => {
		const normalized = [...new Set(directoryPaths.map(normalizeDirectoryKey).filter(Boolean))];
		setExpandedDirectories((current) =>
			sameStringList(current, normalized) ? current : normalized,
		);
		if (normalized.length > 0) {
			setLoadedDirectories((current) => {
				const loaded = new Set(current);
				const missing = normalized.filter((dir) => !loaded.has(dir));
				return missing.length === 0 ? current : [...current, ...missing];
			});
		}
	};

	const loadAncestors = (relativePath: string) => {
		const ancestors = ancestorDirectories(relativePath).filter(Boolean);
		setAncestorDirectoriesState((current) =>
			sameStringList(current, ancestors) ? current : ancestors,
		);
		if (ancestors.length > 0) {
			setLoadedDirectories((current) => {
				const loaded = new Set(current);
				const missing = ancestors.filter((dir) => !loaded.has(dir));
				return missing.length === 0 ? current : [...current, ...missing];
			});
		}
	};

	const onFolderRenamed = async (
		sourcePath: string,
		destinationPath: string,
		expanded: boolean,
	) => {
		const sourceKey = normalizeDirectoryKey(sourcePath);
		const destKey = normalizeDirectoryKey(destinationPath);
		const sourcePrefix = `${sourceKey}/`;
		const remap = (dir: string): string =>
			dir === sourceKey
				? destKey
				: dir.startsWith(sourcePrefix)
					? `${destKey}/${dir.slice(sourcePrefix.length)}`
					: dir;

		if (workspaceDirectory) {
			queryClient.removeQueries({
				predicate: (query) => {
					const key = query.queryKey;
					if (key[0] !== "kilo.files" || key[1] !== "directory" || key[2] !== workspaceDirectory) {
						return false;
					}
					const dir = typeof key[3] === "string" ? key[3] : "";
					return dir === sourceKey || dir.startsWith(sourcePrefix);
				},
			});
		}

		setLoadedDirectories((current) => {
			const next = [...new Set(current.map(remap))];
			if (expanded && destKey && !next.includes(destKey)) next.push(destKey);
			return sameStringList(current, next) ? current : next;
		});
		setExpandedDirectories((current) => {
			const next = [...new Set(current.map(remap))];
			if (expanded && destKey && !next.includes(destKey)) next.push(destKey);
			return sameStringList(current, next) ? current : next;
		});

		if (!workspaceDirectory) return;
		const parentKey = parentDirectoryKey(destKey);
		await queryClient.invalidateQueries({
			queryKey: filesDirectoryQueryKey(workspaceDirectory, parentKey),
			exact: true,
		});
		if (expanded && destKey) {
			await queryClient.invalidateQueries({
				queryKey: filesDirectoryQueryKey(workspaceDirectory, destKey),
				exact: true,
			});
		}
	};

	const retryDirectory = async (directoryPath: string) => {
		if (!workspaceDirectory) return;
		await queryClient.refetchQueries({
			queryKey: filesDirectoryQueryKey(workspaceDirectory, directoryPath),
			exact: true,
		});
	};

	const retrySearch = async () => {
		if (!workspaceDirectory || !activeSearchQuery) return;
		await searchResult.refetch();
	};

	const markSearchStale = (options?: { readonly immediate?: boolean }) => {
		needsServerRefreshRef.current = true;
		if (!searchingRef.current) return;

		if (options?.immediate) {
			if (watcherThrottleTimerRef.current !== null) {
				clearTimeout(watcherThrottleTimerRef.current);
				watcherThrottleTimerRef.current = null;
			}
			lastWatcherBumpAtRef.current = Date.now();
			setSearchEpoch((epoch) => epoch + 1);
			return;
		}

		const elapsed = Date.now() - lastWatcherBumpAtRef.current;
		if (elapsed >= WATCHER_SEARCH_REFRESH_THROTTLE_MS) {
			if (watcherThrottleTimerRef.current !== null) {
				clearTimeout(watcherThrottleTimerRef.current);
				watcherThrottleTimerRef.current = null;
			}
			lastWatcherBumpAtRef.current = Date.now();
			setSearchEpoch((epoch) => epoch + 1);
			return;
		}

		if (watcherThrottleTimerRef.current === null) {
			watcherThrottleTimerRef.current = setTimeout(() => {
				watcherThrottleTimerRef.current = null;
				if (!searchingRef.current) return;
				lastWatcherBumpAtRef.current = Date.now();
				setSearchEpoch((epoch) => epoch + 1);
			}, WATCHER_SEARCH_REFRESH_THROTTLE_MS - elapsed);
		}
	};

	const refresh = async () => {
		if (!workspaceDirectory) return;
		needsServerRefreshRef.current = true;
		if (searchingRef.current) {
			lastWatcherBumpAtRef.current = Date.now();
			setSearchEpoch((epoch) => epoch + 1);
		}
		await queryClient.refetchQueries({
			queryKey: filesDirectoryPrefixKey(workspaceDirectory),
			type: "active",
		});
	};

	return {
		paths,
		ignoredPaths: combined.ignoredPaths,
		loadingDirectories: combined.loadingDirectories,
		rootLoading,
		rootError: combined.rootError,
		directoryError: combined.directoryError,
		searchError,
		searchTruncated,
		searchEmpty,
		syncExpandedDirectories,
		loadAncestors,
		onFolderRenamed,
		retryDirectory,
		retrySearch,
		refresh,
		markSearchStale,
	};
}
