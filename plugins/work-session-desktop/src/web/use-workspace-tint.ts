import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { WorkSessions, Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";

/** The colour of a work session's workspace; undefined with no workspace, or one without a colour. */
export function useWorkspaceTint(workSessionId: string | undefined): string | undefined {
	const workspaceId = useDomainObjectState(
		WorkSessions,
		(state) => state.workSessions.find((session) => session.id === workSessionId)?.workspaceId,
	);
	return useDomainObjectState(
		Workspaces,
		(state) => state.workspaces.find((workspace) => workspace.id === workspaceId)?.color,
	);
}
