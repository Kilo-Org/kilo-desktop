import type { PluginSdk } from "@kilo-desktop/kernel";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import { WorkSessionNavigation, WorkSessionsView } from "../../contracts";

/**
 * The work session this window shows: the open one, while the home view is up
 * and no work sessions view covers it. A view whose plugin is off covers nothing.
 */
export function workSessionOnScreen(
	sdk: Pick<PluginSdk, "domainObjects" | "extensions" | "windowId">,
): string | null {
	const navigation = sdk.domainObjects.get(WorkSessionNavigation)?.getState();
	if (!navigation?.activeWorkSessionId) return null;
	const windows = sdk.domainObjects.get(Navigation)?.getState().windows;
	const path = windows?.[sdk.windowId ?? "main"]?.path ?? "/";
	const covered = sdk.extensions.list(WorkSessionsView).some(({ key }) => key === navigation.view);
	return path === "/" && !covered ? navigation.activeWorkSessionId : null;
}
