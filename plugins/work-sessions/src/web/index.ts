import { definePlugin } from "@kilo-desktop/kernel";

import { activateAppNavigation } from "./app-navigation";
import { activateAttention } from "./attention";
import { activateCanvas } from "./canvas";
import { activateHome } from "./home";
import { activateList } from "./list";
import { activateNotifications } from "./notifications";
import { activatePanes } from "./panes";
import { activateReadingMode } from "./reading-mode";
import { activateResourceActions } from "./resource-actions";
import { activateSaved } from "./saved";
import { activateSessionCleanupSettings } from "./session-cleanup";
import { activateViews } from "./views";
import { activateNavigation } from "./navigation";
import { activateWorkspaces } from "./workspaces";

/**
 * kilo.work-sessions in a window, composed from areas that meet through the
 * plugin's contracts and `./shared`. The window area goes first: it provides
 * `kilo.work-sessions/work-session-navigation`, which every other area reads.
 */
export const workSessionsWebEntry = definePlugin({
	register(sdk) {
		const windowCtx = activateNavigation(sdk);
		const windowSdk = windowCtx
			? { ...sdk, domainObjects: { ...sdk.domainObjects, ...windowCtx.domainObjects } }
			: sdk;
		activateCanvas(sdk);
		activatePanes(windowSdk);
		activateReadingMode(sdk);
		activateViews(sdk);
		activateSaved(sdk);
		activateAttention(windowSdk);
		activateList(windowSdk);
		activateHome(sdk);
		activateNotifications(windowSdk);
		activateSessionCleanupSettings(sdk);
		activateAppNavigation(sdk);
		activateWorkspaces(windowSdk);
		activateResourceActions(sdk);
	},
});
