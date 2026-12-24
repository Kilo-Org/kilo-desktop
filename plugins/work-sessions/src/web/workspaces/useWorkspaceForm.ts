import { useState, type DragEvent } from "react";

import { DEFAULT_WORKSPACE_IDENTITY_COLOR, type WorkspaceFolderInput } from "../../contracts";
import { KernelDialogs } from "@kilo-desktop/kernel";
import { useContextKey, useDomainObject, useKernel } from "@kilo-desktop/kernel/web";

import { droppedFolders, withAddedPaths, withoutFolder, withPrimary } from "./folder-list";

/** The folder picking a workspace form needs from the host. */
export interface WorkspaceFormShell {
	readonly canPickDirectories: boolean;
	showOpenDialog(options: {
		kind: "directory";
		multiple: boolean;
	}): Promise<{ canceled: boolean; paths: string[] }>;
	getPathForFile(file: File): string | null;
}

/** Folder picking through the kernel: the OS picker and dropped folders, desktop only. */
export function useFolderPicking(): WorkspaceFormShell {
	const dialogs = useDomainObject(KernelDialogs);
	const kernel = useKernel();
	const desktop = useContextKey("kernel/desktop");
	return {
		canPickDirectories: desktop && dialogs !== null,
		showOpenDialog: async () => {
			const { paths } = await dialogs!.methods.open({ directory: true, multiple: true });
			return { canceled: paths.length === 0, paths };
		},
		getPathForFile: (file) => kernel.pathForFile(file),
	};
}

/** A new workspace's fields before it is created (existing ones are edited in workspace settings). */
export function useWorkspaceForm(options: { shell: WorkspaceFormShell }) {
	const [name, setName] = useState("");
	const [color, setColor] = useState<string>(DEFAULT_WORKSPACE_IDENTITY_COLOR);
	const [folders, setFolders] = useState<WorkspaceFolderInput[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [isDragging, setIsDragging] = useState(false);
	const canPickDirectories = options.shell.canPickDirectories;

	const addPaths = (paths: string[]) => setFolders((current) => withAddedPaths(current, paths));

	const chooseFolders = async () => {
		setError(null);
		if (!canPickDirectories) {
			setError("Folder selection requires the desktop app.");
			return;
		}
		try {
			const result = await options.shell.showOpenDialog({ kind: "directory", multiple: true });
			if (!result.canceled) addPaths(result.paths);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Could not open the folder picker.");
		}
	};

	const onDrop = (event: DragEvent) => {
		event.preventDefault();
		if (!canPickDirectories) return;
		const { paths, error: dropError } = droppedFolders(event, options.shell.getPathForFile);
		setError(dropError);
		addPaths(paths);
	};

	const removeFolder = (path: string) => setFolders((current) => withoutFolder(current, path));

	const makePrimary = (path: string) => setFolders((current) => withPrimary(current, path));

	const validate = (): boolean => {
		setError(null);
		if (folders.length === 0) {
			setError("Add at least one folder.");
			return false;
		}
		return true;
	};

	return {
		name,
		setName,
		color,
		setColor,
		folders,
		error,
		setError,
		isDragging,
		setIsDragging,
		canPickDirectories,
		chooseFolders,
		onDrop,
		removeFolder,
		makePrimary,
		validate,
	};
}
