import { useState, type DragEvent } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";

import { Workspaces, type Workspace, type WorkspaceFolderInput } from "../../../contracts";
import { droppedFolders, withAddedPaths, withoutFolder, withPrimary } from "../folder-list";
import { useFolderPicking } from "../useWorkspaceForm";

type WorkspaceChanges = { name?: string; color?: string; folders?: WorkspaceFolderInput[] };

/**
 * Workspace settings save as they are made: every edit sends the workspace's
 * current fields with that one change, so the page always reflects what is
 * stored rather than a local draft.
 */
export function useWorkspaceSettings(workspace: Workspace) {
	const workspaces = useDomainObject(Workspaces);
	const shell = useFolderPicking();
	const [error, setError] = useState<string | null>(null);
	const folders = workspace.folders.map(({ path, isPrimary }) => ({ path, isPrimary }));

	const save = async (changes: WorkspaceChanges) => {
		if (!workspaces) return;
		setError(null);
		try {
			await workspaces.methods.update({
				id: workspace.id,
				name: workspace.name,
				...(workspace.color ? { color: workspace.color } : {}),
				folders,
				...changes,
			});
		} catch (reason) {
			setError(reason instanceof Error && reason.message ? reason.message : "Could not save.");
		}
	};

	const addPaths = (paths: readonly string[]) => {
		const next = withAddedPaths(folders, paths);
		if (next.length > folders.length) void save({ folders: next });
	};

	return {
		error,
		canPickDirectories: shell.canPickDirectories,
		rename: (name: string) => {
			if (name.trim() !== workspace.name) void save({ name: name.trim() });
		},
		setColor: (color: string) => void save({ color }),
		makePrimary: (path: string) => void save({ folders: withPrimary(folders, path) }),
		removeFolder: (path: string) => void save({ folders: withoutFolder(folders, path) }),
		chooseFolders: async () => {
			setError(null);
			try {
				const result = await shell.showOpenDialog({ kind: "directory", multiple: true });
				if (!result.canceled) addPaths(result.paths);
			} catch (reason) {
				setError(reason instanceof Error ? reason.message : "Could not open the folder picker.");
			}
		},
		onDrop: (event: DragEvent) => {
			event.preventDefault();
			if (!shell.canPickDirectories) return;
			const dropped = droppedFolders(event, shell.getPathForFile);
			setError(dropped.error);
			addPaths(dropped.paths);
		},
	};
}
