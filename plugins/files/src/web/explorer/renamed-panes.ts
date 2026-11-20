import { basename, FILE_OBJECT_TYPE } from "../../contracts/panes.js";

interface PaneFacts {
	readonly id: string;
	readonly object?: { readonly type: string; readonly id: string } | undefined;
}

export interface RenamedPane {
	readonly paneId: string;
	readonly object: { readonly type: typeof FILE_OBJECT_TYPE; readonly id: string };
	/** The new name, for a pane showing the renamed file itself (not one inside a renamed folder). */
	readonly title?: string;
}

/**
 * The panes showing a renamed file, or a file inside a renamed folder, with
 * the object each should show now. Paths are absolute with their folder's
 * separator, as `absoluteFilePath` builds them.
 */
export function renamedPanes(panes: readonly PaneFacts[], from: string, to: string): RenamedPane[] {
	const separator = from.includes("\\") ? "\\" : "/";
	return panes.flatMap((pane) => {
		if (pane.object?.type !== FILE_OBJECT_TYPE) return [];
		const path = pane.object.id;
		if (path === from) {
			return [{ paneId: pane.id, object: { type: FILE_OBJECT_TYPE, id: to }, title: basename(to) }];
		}
		if (!path.startsWith(`${from}${separator}`)) return [];
		return [
			{
				paneId: pane.id,
				object: { type: FILE_OBJECT_TYPE, id: `${to}${path.slice(from.length)}` },
			},
		];
	});
}
