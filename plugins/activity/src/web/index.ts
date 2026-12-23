import { definePlugin, KernelCommand } from "@kilo-desktop/kernel";
import {
	NavigationItem,
	WorkSessionsView,
	WorkSessionsWindow,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { ACTIVITY_VIEW, Tasks } from "../contracts";
import { ActivityCount, ActivityView } from "./ActivityView";

export const activityWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(WorkSessionsView, "activity", { component: ActivityView });
		if (sdk.context.get("kernel/secondaryWindow")) return;
		sdk.extensions.implement(NavigationItem, "activity", { count: ActivityCount });
		sdk.extensions.implement(KernelCommand, "show", () =>
			sdk.domainObjects.get(WorkSessionsWindow)?.methods.showView({ view: ACTIVITY_VIEW }),
		);
		sdk.extensions.implement(KernelCommand, "refresh", () =>
			sdk.domainObjects.get(Tasks)?.methods.refresh({}),
		);
	},
});
