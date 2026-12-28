import { AppWindowIcon } from "lucide-react";

import { definePlugin, KernelCommand } from "@kilo-desktop/kernel";
import {
	EMPTY_WORK_SESSION_PANES,
	findPaneGroup,
	PaneArrangement,
	Panes,
	setActivePane,
	WorkSessionsWindow,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { DESKTOP_ARRANGEMENT_ID, DESKTOP_COMMANDS } from "../contracts";
import { DESKTOP_BACKGROUND_IDS, desktopBackground } from "./desktop-background";
import { DesktopCanvas } from "./DesktopCanvas";
import {
	captureDesktopTemplateData,
	raiseWindowFrame,
	restoreDesktopTemplateData,
	seedDesktopFrames,
} from "./desktop-layout";

/**
 * kilo.work-session-desktop in a window: registers the floating OS-style
 * `kilo.work-sessions/pane-arrangement`, the `toggle-desktop` command and a
 * command per desktop background.
 */
export const workSessionDesktopWebEntry = definePlugin({
	register(sdk) {
		if (sdk.context.get("kernel/secondaryWindow")) return;

		sdk.extensions.implement(PaneArrangement, "desktop", {
			icon: AppWindowIcon,
			component: DesktopCanvas,
			canExpandSinglePane: true,
			dragMode: "floating",
			onAfterDrop(layout, viewport) {
				const seeded = seedDesktopFrames(layout, viewport);
				const activeGroup = findPaneGroup(seeded, seeded.activePaneId);
				return activeGroup ? raiseWindowFrame(seeded, activeGroup.id) : seeded;
			},
			onFrameFocus(layout, paneId, viewport) {
				const group = findPaneGroup(layout, paneId);
				if (!group) return layout;
				const seeded = seedDesktopFrames(layout, viewport);
				return raiseWindowFrame(setActivePane(seeded, paneId), group.id);
			},
			captureTemplateData: captureDesktopTemplateData,
			restoreTemplateData: restoreDesktopTemplateData,
		});

		sdk.extensions.implement(KernelCommand, DESKTOP_COMMANDS.toggle, () => {
			const panes = sdk.domainObjects.get(Panes);
			const win = sdk.domainObjects.get(WorkSessionsWindow);
			const workSessionId = win?.getState().activeWorkSessionId;
			if (!panes || !workSessionId) return;
			const current = panes.getState().byWorkSession[workSessionId] ?? EMPTY_WORK_SESSION_PANES;
			const next =
				current.arrangement === DESKTOP_ARRANGEMENT_ID ? "tiles" : DESKTOP_ARRANGEMENT_ID;
			void panes.methods
				.setArrangement({ workSessionId, arrangement: next })
				.catch(() => undefined);
		});

		// Windows usually cover the desktop's own picker, so each background is a command too.
		for (const id of DESKTOP_BACKGROUND_IDS) {
			sdk.extensions.implement(KernelCommand, `background-${id}`, () => desktopBackground.set(id));
		}
	},
});
