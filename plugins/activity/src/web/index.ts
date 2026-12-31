import { ListTodoIcon } from "lucide-react";

import { definePlugin, KernelCommand } from "@kilo-desktop/kernel";
import { AttachmentCard } from "@kilo-desktop/plugin-chat/contracts";
import {
	NavigationItem,
	WorkSessionsView,
	WorkSessionsWindow,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { ACTIVITY_VIEW, Tasks } from "../contracts";
import { ActivityCount, ActivityView } from "./ActivityView";
import { TaskCardDetails } from "./TaskCardDetails";

export const activityWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(WorkSessionsView, "activity", { component: ActivityView });
		sdk.extensions.implement(AttachmentCard, "task", {
			icon: ListTodoIcon,
			Details: TaskCardDetails,
		});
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
