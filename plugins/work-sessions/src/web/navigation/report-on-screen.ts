import type { PluginSdk } from "@kilo-desktop/kernel";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import {
	WorkSessionNavigation,
	WorkSessions,
	WorkSessionsView,
	type WindowOnScreen,
} from "../../contracts";
import { watchDomain } from "../attention/live-activity";
import { workSessionOnScreen } from "../shared/on-screen";

/**
 * Tells `kilo.work-sessions/work-sessions` what this window shows, whenever it
 * changes. A pop-out shows no work session, but still says whether it is
 * visible: someone may be looking at it while the main window is hidden.
 */
export function reportOnScreen(sdk: PluginSdk): void {
	let reported: string | undefined;
	const report = () => {
		const workSessions = sdk.domainObjects.get(WorkSessions);
		if (!workSessions) {
			reported = undefined;
			return;
		}
		const shown: WindowOnScreen = {
			workSessionId: workSessionOnScreen(sdk),
			visible: document.visibilityState !== "hidden",
		};
		const key = JSON.stringify(shown);
		if (key === reported) return;
		reported = key;
		workSessions.methods.reportOnScreen(shown).catch((error: unknown) => {
			if (reported === key) reported = undefined;
			sdk.logger.warn("Could not report what this window shows", error);
		});
	};
	watchDomain(sdk, WorkSessionNavigation, report);
	watchDomain(sdk, Navigation, report);
	watchDomain(sdk, WorkSessions, report);
	sdk.onDispose(sdk.extensions.subscribe(WorkSessionsView, report));
	document.addEventListener("visibilitychange", report);
	sdk.onDispose(() => document.removeEventListener("visibilitychange", report));
}
