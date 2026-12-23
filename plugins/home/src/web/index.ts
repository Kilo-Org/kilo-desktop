import { definePlugin, KernelCommand } from "@kilo-desktop/kernel";
import {
	NavigationItem,
	WorkSessionsView,
	WorkSessionsWindow,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { HOME_VIEW, Tasks } from "../contracts";
import { HomeCount, HomeView } from "./HomeView";

export const homeWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(WorkSessionsView, "home", { component: HomeView });
		if (sdk.context.get("kernel/secondaryWindow")) return;
		sdk.extensions.implement(NavigationItem, "home", { count: HomeCount });
		sdk.extensions.implement(KernelCommand, "show", () =>
			sdk.domainObjects.get(WorkSessionsWindow)?.methods.showView({ view: HOME_VIEW }),
		);
		sdk.extensions.implement(KernelCommand, "refresh", () =>
			sdk.domainObjects.get(Tasks)?.methods.refresh({}),
		);
	},
});
