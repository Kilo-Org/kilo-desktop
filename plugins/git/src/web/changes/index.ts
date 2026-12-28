import { KernelCommand, type PluginSdk } from "@kilo-desktop/kernel";
import { PaneKind, WorkSessionsWindow } from "@kilo-desktop/plugin-work-sessions/contracts";

import { CHANGES_PANE_KIND } from "../../contracts";
import type { GitWindow } from "../shared/git-window";
import { keepRepositoryReadsCurrent } from "../shared/keep-reads-current";
import { withRepositoryQueries } from "../shared/repository-queries";
import { ChangesIcon, ChangesPane } from "./ChangesPane";

/** Shows the Changes pane of the work session this window has open, opening it in its own tab group. */
async function openChanges(sdk: PluginSdk): Promise<void> {
	await sdk.domainObjects
		.get(WorkSessionsWindow)
		?.methods.openPane({ kind: CHANGES_PANE_KIND, placement: "group" });
}

/** The Changes pane kind, which keeps every area's repository reads current, and Open Changes. */
export function activateChanges(sdk: PluginSdk, window: GitWindow): void {
	sdk.extensions.implementWith(PaneKind, "changes", (ctx) => {
		keepRepositoryReadsCurrent(ctx, window);
		return {
			component: withRepositoryQueries(window.queries, ChangesPane),
			icon: ChangesIcon,
		};
	});
	sdk.extensions.implement(KernelCommand, "open-changes", () => openChanges(sdk));
}
