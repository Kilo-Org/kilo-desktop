import type { FileTreeBatchOperation } from "@pierre/trees";

const MAX_BATCH_OPERATIONS = 250;

export type TreeReconciliationPlan =
	| { readonly kind: "noop" }
	| { readonly kind: "reset" }
	| { readonly kind: "batch"; readonly operations: readonly FileTreeBatchOperation[] };

/** Strips trailing slashes so directory keys are canonical (`""` for root, `"src/lib"` for folders). */
export function normalizeDirectoryKey(directoryPath: string): string {
	return directoryPath.replace(/\/+$/u, "");
}

/**
 * Returns every ancestor directory key for a workspace-relative path, root-first.
 * `"a/b/c.ts"` -> `["", "a", "a/b"]`; `"a/b/"` -> `["", "a"]`; `"file.ts"` -> `[""]`.
 */
export function ancestorDirectories(relativePath: string): string[] {
	const trimmed = normalizeDirectoryKey(relativePath);
	if (!trimmed) return [""];
	const parts = trimmed.split("/");
	const ancestors = [""];
	for (let i = 0; i < parts.length - 1; i += 1) {
		ancestors.push(parts.slice(0, i + 1).join("/"));
	}
	return ancestors;
}

/**
 * Merges all loaded directory listings with optional search results (plus
 * ancestor folder stubs for deep matches), deduplicated and sorted.
 */
export function mergeTreePaths(
	directoryListings: ReadonlyMap<string, readonly string[]>,
	searchPaths?: readonly string[],
): string[] {
	const merged = new Set<string>();
	for (const entries of directoryListings.values()) {
		for (const entry of entries) {
			merged.add(entry);
		}
	}
	if (searchPaths) {
		for (const match of searchPaths) {
			merged.add(match);
			const trimmed = normalizeDirectoryKey(match);
			let slash = trimmed.indexOf("/");
			while (slash !== -1) {
				merged.add(`${trimmed.slice(0, slash)}/`);
				slash = trimmed.indexOf("/", slash + 1);
			}
		}
	}
	return [...merged].sort((a, b) => a.localeCompare(b));
}

/**
 * Drops any loaded directory whose parent listing is loaded and no longer
 * contains that directory (e.g. after a folder was deleted or renamed).
 */
export function pruneVanishedDirectories(
	loadedDirectories: readonly string[],
	directoryListings: ReadonlyMap<string, readonly string[]>,
): string[] {
	const listingSets = new Map<string, Set<string>>();
	const hasEntry = (parentKey: string, childFolderPath: string): boolean => {
		const raw = directoryListings.get(parentKey);
		if (!raw) return true;
		let set = listingSets.get(parentKey);
		if (!set) {
			set = new Set(raw);
			listingSets.set(parentKey, set);
		}
		return set.has(childFolderPath);
	};

	const kept: string[] = [];
	for (const dir of loadedDirectories) {
		if (dir === "") {
			kept.push("");
			continue;
		}
		const segments = dir.split("/");
		let stillExists = true;
		for (let i = 0; i < segments.length; i += 1) {
			const parentKey = i === 0 ? "" : segments.slice(0, i).join("/");
			const childFolderPath = `${segments.slice(0, i + 1).join("/")}/`;
			if (!hasEntry(parentKey, childFolderPath)) {
				stillExists = false;
				break;
			}
		}
		if (stillExists) kept.push(dir);
	}
	return kept;
}

function pathDepth(entry: string): number {
	const trimmed = normalizeDirectoryKey(entry);
	if (!trimmed) return 0;
	let depth = 0;
	for (let i = 0; i < trimmed.length; i += 1) {
		if (trimmed.charCodeAt(i) === 47) depth += 1;
	}
	return depth;
}

function hasRemovedDirectoryAncestor(entry: string, removedSet: ReadonlySet<string>): boolean {
	const trimmed = normalizeDirectoryKey(entry);
	let slash = trimmed.indexOf("/");
	while (slash !== -1) {
		if (removedSet.has(`${trimmed.slice(0, slash)}/`)) return true;
		slash = trimmed.indexOf("/", slash + 1);
	}
	return false;
}

/**
 * Computes whether to update `@pierre/trees` via incremental `batch()` ops,
 * fall back to `resetPaths()`, or skip when unchanged.
 */
export function reconcileTreePaths(
	previous: readonly string[],
	next: readonly string[],
): TreeReconciliationPlan {
	if (previous.length === next.length && previous.every((item, index) => item === next[index])) {
		return { kind: "noop" };
	}
	if (previous.length === 0) {
		return { kind: "reset" };
	}

	const previousSet = new Set(previous);
	const nextSet = new Set(next);
	const added: string[] = [];
	const removed: string[] = [];

	for (const item of next) {
		if (!previousSet.has(item)) added.push(item);
	}
	for (const item of previous) {
		if (!nextSet.has(item)) removed.push(item);
	}

	if (added.length === 0 && removed.length === 0) {
		return { kind: "noop" };
	}
	if (added.length + removed.length > MAX_BATCH_OPERATIONS) {
		return { kind: "reset" };
	}

	// File/folder kind swaps at the same path (e.g. `foo` <-> `foo/`) are safer via reset.
	const removedBase = new Set(removed.map(normalizeDirectoryKey));
	for (const item of added) {
		if (removedBase.has(normalizeDirectoryKey(item))) {
			return { kind: "reset" };
		}
	}

	const removedSet = new Set(removed);
	const prunedRemovals = removed
		.filter((item) => !hasRemovedDirectoryAncestor(item, removedSet))
		.sort((a, b) => pathDepth(b) - pathDepth(a) || a.localeCompare(b));
	const orderedAdditions = added.sort((a, b) => pathDepth(a) - pathDepth(b) || a.localeCompare(b));

	const operations: FileTreeBatchOperation[] = [
		...prunedRemovals.map((item): FileTreeBatchOperation => ({
			type: "remove",
			path: item,
			...(item.endsWith("/") ? { recursive: true } : {}),
		})),
		...orderedAdditions.map((item): FileTreeBatchOperation => ({
			type: "add",
			path: item,
		})),
	];

	return { kind: "batch", operations };
}
