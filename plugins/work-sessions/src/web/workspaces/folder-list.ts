import type { DragEvent } from "react";

import type { WorkspaceFolderInput } from "../../contracts";

/** Folder list edits shared by the workspace form (create) and workspace settings (live). */

export function withAddedPaths(
	folders: readonly WorkspaceFolderInput[],
	paths: readonly string[],
): WorkspaceFolderInput[] {
	const known = new Set(folders.map((folder) => folder.path));
	const additions = [...new Set(paths)].filter((path) => path && !known.has(path));
	return [
		...folders,
		...additions.map((path, index) => ({ path, isPrimary: folders.length === 0 && index === 0 })),
	];
}

/** Removes `path`; the next folder becomes primary when the primary goes. */
export function withoutFolder(
	folders: readonly WorkspaceFolderInput[],
	path: string,
): WorkspaceFolderInput[] {
	const remaining = folders.filter((folder) => folder.path !== path);
	if (remaining.length > 0 && !remaining.some((folder) => folder.isPrimary)) {
		return remaining.map((folder, index) => ({ ...folder, isPrimary: index === 0 }));
	}
	return remaining;
}

/** Moves `path` first and makes it the only primary. */
export function withPrimary(
	folders: readonly WorkspaceFolderInput[],
	path: string,
): WorkspaceFolderInput[] {
	const selected = folders.find((folder) => folder.path === path);
	if (!selected) return [...folders];
	return [selected, ...folders.filter((folder) => folder.path !== path)].map((folder, index) => ({
		...folder,
		isPrimary: index === 0,
	}));
}

/** The folder paths dropped on a drop zone, and why any of the drop was refused. */
export function droppedFolders(
	event: DragEvent,
	pathForFile: (file: File) => string | null,
): { paths: string[]; error: string | null } {
	const paths: string[] = [];
	let hasInvalidEntry = false;
	for (const item of event.dataTransfer.items) {
		const entry = item.webkitGetAsEntry();
		if (!entry?.isDirectory) {
			hasInvalidEntry = true;
			continue;
		}
		const file = item.getAsFile();
		const path = file ? pathForFile(file) : null;
		if (path) paths.push(path);
	}
	if (hasInvalidEntry) return { paths, error: "Only folders can be added to a workspace." };
	if (paths.length === 0) return { paths, error: "Dropped folders could not be resolved." };
	return { paths, error: null };
}
