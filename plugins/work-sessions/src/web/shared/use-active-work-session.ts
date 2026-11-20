import { useDomainObjectState } from "@kilo-desktop/kernel/web";

import {
	WorkSessions,
	WorkSessionsWindow,
	Workspaces,
	type WorkSession,
	type WorkSessionFolder,
	type WorkSessionsState,
	type WorkSessionsWindowState,
	type Workspace,
	type WorkspacesState,
} from "../../contracts";
import { foldersOf } from "./pane-path";

const selectActiveId = (state: WorkSessionsWindowState) => state.activeWorkSessionId;

/** The work session open in this window, or null on the New Session page. */
export function useActiveWorkSession(): WorkSession | null {
	const activeId = useDomainObjectState(WorkSessionsWindow, selectActiveId) ?? null;
	return useWorkSession(activeId);
}

/** A work session by id, while it exists. */
export function useWorkSession(workSessionId: string | null): WorkSession | null {
	const select = (state: WorkSessionsState) =>
		workSessionId === null
			? null
			: (state.workSessions.find((workSession) => workSession.id === workSessionId) ?? null);
	return useDomainObjectState(WorkSessions, select) ?? null;
}

/** The workspace a work session belongs to, when it still exists. */
export function useWorkSessionWorkspace(workSession: WorkSession | null): Workspace | null {
	const workspaceId = workSession?.workspaceId ?? null;
	const select = (state: WorkspacesState) =>
		workspaceId === null
			? null
			: (state.workspaces.find((workspace) => workspace.id === workspaceId) ?? null);
	return useDomainObjectState(Workspaces, select) ?? null;
}

/** Where a work session works: its copy, else its workspace's primary folder. */
export function workSessionDirectory(
	workSession: WorkSession,
	workspace: Workspace | null,
): string | null {
	return (
		workSession.directory ??
		workspace?.folders.find((folder) => folder.isPrimary)?.path ??
		workspace?.folders[0]?.path ??
		null
	);
}

/** The folders a work session shows ({@link foldersOf}), following the session and its workspace. */
export function useWorkSessionFolders(workSessionId: string): WorkSessionFolder[] {
	const workSession = useWorkSession(workSessionId);
	return foldersOf(workSession, useWorkSessionWorkspace(workSession));
}

/** {@link workSessionDirectory} for a component, following the workspace. */
export function useWorkSessionDirectory(workSession: WorkSession): string | null {
	return workSessionDirectory(workSession, useWorkSessionWorkspace(workSession));
}
