import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";

import { Workspaces, type Workspace, type WorkspaceFolderInput } from "../../../contracts";
import { OVERRIDES_KEY } from "../../global-defaults/useGlobalDefaults";
import { droppedFolders, withAddedPaths, withoutFolder, withPrimary } from "../folder-list";
import { useFolderPicking } from "../useWorkspaceForm";

type WorkspaceChanges = {
	name?: string;
	color?: string;
	folders?: (current: WorkspaceFolderInput[]) => WorkspaceFolderInput[];
};

/**
 * Updates replace the whole workspace. Queue by id and read at execution time
 * so a click that also blurs the name field can't undo the pending rename.
 */
export function useWorkspaceSettings(workspace: Workspace) {
	const workspaces = useDomainObject(Workspaces);
	const queryClient = useQueryClient();
	const shell = useFolderPicking();
	const [error, setError] = useState<string | null>(null);
	const { mutate: save } = useMutation({
		scope: { id: `kilo.work-sessions/overview:${workspace.id}` },
		onMutate: () => setError(null),
		mutationFn: async (changes: WorkspaceChanges) => {
			if (!workspaces) return;
			const current = workspaces.getState().workspaces.find((item) => item.id === workspace.id);
			if (!current) return;
			const folders = current.folders.map(({ path, isPrimary }) => ({ path, isPrimary }));
			const next = changes.folders?.(folders) ?? folders;
			if (changes.folders && next === folders) return;
			await workspaces.methods.update({
				id: current.id,
				name: changes.name ?? current.name,
				color: changes.color ?? current.color,
				folders: next,
			});
		},
		onSuccess: (_, changes) => {
			if (changes.folders) void queryClient.invalidateQueries({ queryKey: OVERRIDES_KEY });
		},
		onError: (reason) => {
			setError(reason instanceof Error && reason.message ? reason.message : "Could not save.");
		},
	});

	const addPaths = (paths: readonly string[]) => {
		if (paths.length === 0) return;
		save({
			folders: (folders) => {
				const next = withAddedPaths(folders, paths);
				return next.length > folders.length ? next : folders;
			},
		});
	};

	return {
		error,
		canPickDirectories: shell.canPickDirectories,
		rename: (name: string) => {
			if (name.trim() !== workspace.name) save({ name: name.trim() });
		},
		setColor: (color: string) => save({ color }),
		makePrimary: (path: string) => save({ folders: (folders) => withPrimary(folders, path) }),
		removeFolder: (path: string) =>
			save({ folders: (folders) => (folders.length > 1 ? withoutFolder(folders, path) : folders) }),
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
