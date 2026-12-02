import { basename, FILE_OBJECT_TYPE } from "../../contracts/panes.js";

/**
 * Which panes a renamed or trashed explorer entry touches. Paths are
 * absolute with their folder's separator, as `absoluteFilePath` builds them.
 */

interface PaneFacts {
	readonly id: string;
	readonly object?: { readonly type: string; readonly id: string } | undefined;
}

const separatorOf = (path: string) => (path.includes("\\") ? "\\" : "/");

/** Whether `path` is `entry` itself or inside it. */
export function isAtOrUnder(path: string, entry: string): boolean {
	return path === entry || path.startsWith(`${entry}${separatorOf(entry)}`);
}

/** Where `path` is once `from` moved to `to`; null when the move doesn't touch it. */
export function movedPath(path: string, from: string, to: string): string | null {
	return isAtOrUnder(path, from) ? `${to}${path.slice(from.length)}` : null;
}

const filePath = (pane: PaneFacts) =>
	pane.object?.type === FILE_OBJECT_TYPE ? pane.object.id : undefined;

export interface RenamedPane {
	readonly paneId: string;
	readonly object: { readonly type: typeof FILE_OBJECT_TYPE; readonly id: string };
	/** The new name, for a pane showing the renamed file itself (not one inside a renamed folder). */
	readonly title?: string;
}

/** The panes showing a renamed file, or a file inside a renamed folder, with the object each should show now. */
export function renamedPanes(panes: readonly PaneFacts[], from: string, to: string): RenamedPane[] {
	return panes.flatMap((pane) => {
		const path = filePath(pane);
		const moved = path === undefined ? null : movedPath(path, from, to);
		if (moved === null) return [];
		const object = { type: FILE_OBJECT_TYPE, id: moved };
		return [
			path === from
				? { paneId: pane.id, object, title: basename(to) }
				: { paneId: pane.id, object },
		];
	});
}

/** The ids of the panes showing a trashed file, or a file inside a trashed folder. */
export function panesUnder(panes: readonly PaneFacts[], entry: string): string[] {
	return panes.flatMap((pane) => {
		const path = filePath(pane);
		return path !== undefined && isAtOrUnder(path, entry) ? [pane.id] : [];
	});
}
