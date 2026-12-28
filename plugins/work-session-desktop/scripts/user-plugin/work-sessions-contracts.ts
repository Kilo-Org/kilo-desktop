import type { WorkSessionPanes } from "@kilo-desktop/plugin-work-sessions/contracts";

export {
	clamp,
	findGroup,
	findPaneGroup,
	getPaneColumns,
	movePaneToGroup,
	PANE_MIN_WIDTH,
	setActivePane,
	togglePin,
} from "@kilo-desktop/pane-layout";

// Referenced by id so the user plugin bundle doesn't pull in kilo.work-sessions' full contracts.
export const PaneArrangement = { id: "kilo.work-sessions/pane-arrangement" } as const;
export const Panes = { id: "kilo.work-sessions/panes" } as const;
export const WorkSessions = { id: "kilo.work-sessions/work-sessions" } as const;
export const Workspaces = { id: "kilo.work-sessions/workspaces" } as const;
export const WorkSessionsWindow = { id: "kilo.work-sessions/window" } as const;

export const EMPTY_WORK_SESSION_PANES: WorkSessionPanes = {
	panes: [],
	activePaneId: null,
	layout: null,
	arrangement: "tiles",
};
