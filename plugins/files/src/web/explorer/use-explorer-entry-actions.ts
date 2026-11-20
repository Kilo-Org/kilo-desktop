import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Notifications } from "@kilo-desktop/plugin-shell/contracts";
import { Panes } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Documents } from "../../contracts/index.js";
import { absoluteFilePath } from "../../contracts/panes.js";
import { renamedPanes } from "./renamed-panes.js";

function failureText(error: unknown): string {
	return error instanceof Error ? error.message : "Something went wrong.";
}

/**
 * Renaming and trashing the explorer's entries through main's `documents`.
 * A rename moves the work session's panes showing the entry (or files inside
 * it) to its new path; failures are toasted. Paths are relative to
 * `workspaceDirectory`, `/`-separated, folders without a trailing slash.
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
	const reportFailure = (title: string, error: unknown) =>
		void notifications?.methods
			.toast({ level: "error", title, description: failureText(error) })
			.catch(() => undefined);

	const followRename = async (from: string, to: string) => {
		if (!panes) return;
		const shown = panes.getState().byWorkSession[workSessionId]?.panes ?? [];
		await Promise.all(
			renamedPanes(shown, from, to).map(({ paneId, object, title }) =>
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
	const rename = (relativePath: string, newName: string): Promise<boolean> =>
		Promise.resolve(requireDocuments())
			.then((handle) => handle.methods.rename({ workspaceDirectory, relativePath, newName }))
			.then(
				async (renamed) => {
					await followRename(
						absoluteFilePath(workspaceDirectory, relativePath),
						absoluteFilePath(workspaceDirectory, renamed.relativePath),
					).catch((error: unknown) => reportFailure("Could not update the open tabs", error));
					return true;
				},
				(error: unknown) => {
					reportFailure("Could not rename", error);
					return false;
				},
			);

	/** Moves the entry to the OS trash; the folder watcher updates the tree. */
	const trash = (relativePath: string): Promise<void> =>
		Promise.resolve(requireDocuments())
			.then((handle) => handle.methods.trash({ workspaceDirectory, relativePath }))
			.then(
				() => undefined,
				(error: unknown) => reportFailure("Could not move to the trash", error),
			);

	return { rename, trash };
}
