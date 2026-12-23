import { KernelCommand, type PluginSdk } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { countBucket } from "@kilo-desktop/ui/lib/reading/buckets";

import {
	NavigationItem,
	SavedItems,
	WorkSessionsView,
	WorkSessionsWindow,
	type NavigationItemCountProps,
	type SavedItemsState,
} from "../../contracts";
import { trackerFor } from "../shared/telemetry";
import { SAVED_VIEW_KEY, SavedView } from "./SavedView";

const selectSavedCount = (state: SavedItemsState) => state.items.length;

function SavedCount({ renderCount }: NavigationItemCountProps) {
	return renderCount(useDomainObjectState(SavedItems, selectSavedCount) ?? 0);
}

export type SavedPageSource = "sidebar" | "toast-view" | "palette";

function trackSavedPageOpened(sdk: PluginSdk, source: SavedPageSource): void {
	const items = sdk.domainObjects.get(SavedItems)?.getState().items ?? [];
	trackerFor(sdk)("saved-page-opened", {
		source,
		itemCount: countBucket(items.length),
		sessionCount: countBucket(new Set(items.map((item) => item.workSessionId)).size),
	});
}

/**
 * The Saved area: the Saved page as one of kilo.work-sessions' own work
 * sessions views (covering every workspace), opened from the session list's
 * "Saved" item, `show-saved` (the palette) or another plugin's toast
 * (`show-saved` with `{ source: "toast-view" }`).
 */
export function activateSaved(sdk: PluginSdk): void {
	sdk.extensions.implement(WorkSessionsView, "saved", { component: SavedView });
	sdk.extensions.implement(NavigationItem, "saved", {
		count: SavedCount,
		onOpen: () => trackSavedPageOpened(sdk, "sidebar"),
	});
	sdk.extensions.implement(KernelCommand, "show-saved", (args) => {
		const source = (args as { source?: unknown } | undefined)?.source;
		trackSavedPageOpened(sdk, source === "toast-view" || source === "sidebar" ? source : "palette");
		void sdk.domainObjects
			.get(WorkSessionsWindow)
			?.methods.showView({ view: SAVED_VIEW_KEY })
			.catch(() => undefined);
	});
}
