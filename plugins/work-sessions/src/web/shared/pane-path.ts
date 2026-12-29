import {
	FileEntity,
	resolvePathInFolders,
	type Pane,
	type PaneImplementation,
	type WorkSessionFolder,
} from "../../contracts";

/**
 * The absolute path of the file a pane shows: its kind's `path`, else the
 * file it opened (`kilo.work-sessions/file`). A kind whose `path` throws is
 * read as showing no file, so a broken plugin can't break the tab menu.
 */
export function paneFilePath(
	pane: Pane,
	implementation: PaneImplementation | undefined,
): string | undefined {
	if (implementation?.path) {
		try {
			const path = implementation.path(pane);
			if (path) return path;
		} catch {
			return undefined;
		}
	}
	return pane.object?.type === FileEntity.id && pane.object.id ? pane.object.id : undefined;
}

/**
 * `absolutePath` inside the session folder holding it, with that folder's
 * separator (VS Code's "auto"); the absolute path itself outside every folder,
 * as VS Code's "Copy Relative Path" does.
 */
export function relativePanePath(
	absolutePath: string,
	folders: readonly WorkSessionFolder[],
): string {
	const resolved = resolvePathInFolders(folders, absolutePath);
	if (!resolved?.relativePath) return absolutePath;
	return resolved.workspaceDirectory.includes("\\")
		? resolved.relativePath.replaceAll("/", "\\")
		: resolved.relativePath;
}
