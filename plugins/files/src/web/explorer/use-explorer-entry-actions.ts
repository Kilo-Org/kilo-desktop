import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Notifications } from "@kilo-desktop/plugin-shell/contracts";
import { Panes } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Documents } from "../../contracts/index.js";
import { absoluteFilePath } from "../../contracts/panes.js";
import { useOpenDocuments } from "../open-documents.js";
import { movedPath, panesUnder, renamedPanes } from "./entry-panes.js";

function failureText(error: unknown): string {
	return error instanceof Error ? error.message : "Something went wrong.";
}

/**
 * Renaming and trashing the explorer's entries through main's `documents`,
 * as VS Code does with open editors: a rename carries the work session's
 * open documents for the entry (or files inside it) to the new path with
 * their unsaved edits, then moves their panes; a rename that would race a
 * save is refused. A trash closes the panes showing what it removed (the
 * person confirmed, unsaved edits included). Failures are toasted. Paths are
 * relative to `workspaceDirectory`, `/`-separated, folders without a
 * trailing slash.
 */
export function useExplorerEntryActions({
	workSessionId,
	workspaceDirectory,
}: {
	readonly workSessionId: string;
	readonly workspaceDirectory: string;
}) {
	const documents = useDomainObject(Documents);
	const panes = useDomainObject(Panes);
	const notifications = useDomainObject(Notifications);
	const openDocuments = useOpenDocuments();
	const reportFailure = (title: string, error: unknown) =>
		void notifications?.methods
			.toast({ level: "error", title, description: failureText(error) })
			.catch(() => undefined);

	const sessionPanes = () => panes?.getState().byWorkSession[workSessionId]?.panes ?? [];

	const followRename = async (from: string, to: string) => {
		for (const document of openDocuments?.under(workSessionId, from) ?? []) {
			const path = document.path();
			const moved = path === null ? null : movedPath(path, from, to);
			if (moved !== null) document.relocate(moved);
		}
		if (!panes) return;
		await Promise.all(
			renamedPanes(sessionPanes(), from, to).map(({ paneId, object, title }) =>
				panes.methods.update({
					workSessionId,
					paneId,
					object,
					...(title ? { title, iconKey: title } : {}),
				}),
			),
		);
	};

	const requireDocuments = () =>
		documents ?? Promise.reject<never>(new Error("Files are unavailable."));

	/** Renames the entry; true once main renamed it. */
	const rename = (relativePath: string, newName: string): Promise<boolean> => {
		const from = absoluteFilePath(workspaceDirectory, relativePath);
		if (openDocuments?.under(workSessionId, from).some((document) => document.saving())) {
			reportFailure("Could not rename", new Error("Wait for the save to finish, then rename."));
			return Promise.resolve(false);
		}
		return Promise.resolve(requireDocuments())
			.then((handle) => handle.methods.rename({ workspaceDirectory, relativePath, newName }))
			.then(
				async (renamed) => {
					await followRename(
						from,
						absoluteFilePath(workspaceDirectory, renamed.relativePath),
					).catch((error: unknown) => reportFailure("Could not update the open tabs", error));
					return true;
				},
				(error: unknown) => {
					reportFailure("Could not rename", error);
					return false;
				},
			);
	};

	/** How many of the session's open documents at or inside the entry have unsaved edits. */
	const unsavedCount = (relativePath: string): number =>
		openDocuments?.dirtyUnder(workSessionId, absoluteFilePath(workspaceDirectory, relativePath))
			.length ?? 0;

	const closePanesUnder = async (entry: string) => {
		if (!panes) return;
		await Promise.all(
			panesUnder(sessionPanes(), entry).map((paneId) =>
				panes.methods.close({ workSessionId, paneId }),
			),
		);
	};

	/** Moves the entry to the OS trash and closes its panes; the folder watcher updates the tree. */
	const trash = (relativePath: string): Promise<void> =>
		Promise.resolve(requireDocuments())
			.then((handle) => handle.methods.trash({ workspaceDirectory, relativePath }))
			.then(
				() =>
					closePanesUnder(absoluteFilePath(workspaceDirectory, relativePath)).catch(
						(error: unknown) => reportFailure("Could not close the open tabs", error),
					),
				(error: unknown) => reportFailure("Could not move to the trash", error),
			);

	return { rename, trash, unsavedCount };
}
