import type { DomainObjectContext, PluginSdk } from "@kilo-desktop/kernel";

import type { WorkSessionNavigation } from "../../contracts";
import { applyDefaultLayout } from "../shared/default-layout";
import { resetListState } from "../shared/list-state";
import { startFromNewWorkSessionPage } from "../shared/new-work-session-start";
import { bindFailureReports } from "../shared/report-failure";
import { implementPaneCommands, implementWorkSessionCommands, openOrShowPane } from "./commands";
import { provideWorkSessionNavigation } from "./provide-navigation";
import { reportOnScreen } from "./report-on-screen";

/**
 * The navigation area: this window's `kilo.work-sessions/work-session-navigation` object, its
 * context keys, and the commands that move between work sessions and panes.
 * Runs first: the other web areas read that object. Only the main
 * window shows work sessions, so secondary windows (pop-outs) only report
 * whether they are visible (see `reportOnScreen`).
 */
export function activateNavigation(
	sdk: PluginSdk,
): DomainObjectContext<typeof WorkSessionNavigation> | undefined {
	resetListState();
	sdk.onDispose(bindFailureReports(sdk));
	if (sdk.context.get("kernel/secondaryWindow")) {
		reportOnScreen(sdk);
		return undefined;
	}
	const { ctx, showInPlace } = provideWorkSessionNavigation(sdk, {
		openPane: (workSessionId, kind, placement) =>
			openOrShowPane(sdk, workSessionId, kind, placement),
		applyDefaultLayout: (workSessionId) => applyDefaultLayout(sdk, workSessionId),
		startWithPane: (kind) => void startFromNewWorkSessionPage(kind),
	});
	reportOnScreen({ ...sdk, domainObjects: { ...sdk.domainObjects, ...ctx.domainObjects } });
	implementWorkSessionCommands(sdk, showInPlace);
	implementPaneCommands(sdk);
	return ctx;
}
