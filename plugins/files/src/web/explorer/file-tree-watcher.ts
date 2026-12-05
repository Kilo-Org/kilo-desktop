import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import useDebounce from "react-use/esm/useDebounce.js";

import { toPosixPath } from "@kilo-desktop/plugin-work-sessions/contracts";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import { useWorkspaceFileChanges } from "../file-changes.js";
import { filesDirectoryPrefixKey, filesDirectoryQueryKey } from "./use-directory-tree.js";

const TRAILING_SLASHES = /\/+$/u;
const WINDOWS_DRIVE_PREFIX = /^[a-z]:\//iu;

/**
 * Query keys for the explorer's live workspace queries. Shared between the
 * FilesView/FilesTree queries and the file-tree-watcher invalidations so a
 * watcher batch lands on exactly the cached queries it affects.
 */
export function filesGitStatusQueryKey(workspaceDirectory: string): readonly unknown[] {
	return ["kilo.files", "git-status", workspaceDirectory];
}

/**
 * Resolves the workspace-relative parent directory key (`""` for root, `"src"`
 * for `"src/index.ts"`) for a native watcher event path, or `null` when the
 * path does not fall under `workspaceDirectory`.
 */
export function parentDirectoryForChange(
	workspaceDirectory: string,
	changePath: string,
): string | null {
	const root = toPosixPath(workspaceDirectory).replace(TRAILING_SLASHES, "");
	const candidate = toPosixPath(changePath).replace(TRAILING_SLASHES, "");
	if (!root || !candidate) return null;

	const caseInsensitive = WINDOWS_DRIVE_PREFIX.test(root);
	const rootComparable = caseInsensitive ? root.toLowerCase() : root;
	const candidateComparable = caseInsensitive ? candidate.toLowerCase() : candidate;

	if (candidateComparable === rootComparable) return "";
	const prefix = `${rootComparable}/`;
	if (!candidateComparable.startsWith(prefix)) return null;

	const relative = candidate.slice(root.length + 1);
	if (!relative) return "";
	const slash = relative.lastIndexOf("/");
	return slash === -1 ? "" : relative.slice(0, slash);
}

const REFRESH_DEBOUNCE_MS = 300;

/**
 * Keeps the explorer's react-query scans in step with disk, vscode-style. All
 * filtering lives in the watcher subscriptions: both are scoped to this
 * pane's root via the `dirs` option (posix-normalized, glob-escaped, `/**`
 * appended, so folders with glob-magic chars such as `proj[1]` work), git status refetches on any matching batch (any
 * change can move decorations, e.g. .git/index churn), and loaded directories
 * refetch only on creates and deletes — scoped to each event's parent
 * directory so churn in one folder never re-reads unrelated expanded folders;
 * updates never affect the directory listings.
 * Matching changes bump monotonic counters — the `useDebounce` dependencies —
 * which arm trailing 300 ms timers to absorb watcher bursts; react-use cancels
 * the timers automatically on unmount. Counters are never reset: a reset would
 * re-arm a timer into a guarded no-op fire and double renders per cycle.
 * useDebounce fires once on mount with the initial deps, hence the zero-count
 * guards; its internal callback ref means a fire always reads the latest
 * committed render, so a fire after a folder switch simply targets the new
 * folder's queries, which is harmless. Window-focus refresh is not this hook's
 * concern: the queries in FilesTree/FilesView own it via their refetchOnWindowFocus option.
 */
export function useFileTreeWatcher(
	workspaceDirectory: string,
	onStructuralChange?: () => void,
): void {
	const queryClient = useQueryClient();
	const onStructuralChangeRef = useLatestRef(onStructuralChange);
	const pendingDirectoriesRef = useRef(new Set<string>());
	const invalidateAllDirectoriesRef = useRef(false);
	const [gitVersion, bumpGitVersion] = useState(0);
	const [listVersion, bumpListVersion] = useState(0);

	useDebounce(
		() => {
			if (gitVersion === 0) return; // useDebounce fires once on mount
			void queryClient.invalidateQueries({
				queryKey: filesGitStatusQueryKey(workspaceDirectory),
			});
		},
		REFRESH_DEBOUNCE_MS,
		[gitVersion],
	);

	useDebounce(
		() => {
			if (listVersion === 0) return; // useDebounce fires once on mount
			const invalidateAll = invalidateAllDirectoriesRef.current;
			const directories = [...pendingDirectoriesRef.current];
			invalidateAllDirectoriesRef.current = false;
			pendingDirectoriesRef.current.clear();

			onStructuralChangeRef.current?.();
			if (invalidateAll) {
				void queryClient.invalidateQueries({
					queryKey: filesDirectoryPrefixKey(workspaceDirectory),
				});
				return;
			}
			for (const directoryPath of directories) {
				void queryClient.invalidateQueries({
					queryKey: filesDirectoryQueryKey(workspaceDirectory, directoryPath),
					exact: true,
				});
			}
		},
		REFRESH_DEBOUNCE_MS,
		[listVersion],
	);

	useWorkspaceFileChanges({
		dirs: [workspaceDirectory],
		onFileChange: () => bumpGitVersion((count) => count + 1),
	});
	useWorkspaceFileChanges({
		dirs: [workspaceDirectory],
		types: ["create", "delete"],
		onFileChange: (changes) => {
			for (const change of changes) {
				const parent = parentDirectoryForChange(workspaceDirectory, change.path);
				if (parent === null) {
					invalidateAllDirectoriesRef.current = true;
				} else {
					pendingDirectoriesRef.current.add(parent);
				}
			}
			bumpListVersion((count) => count + 1);
		},
	});
}
