import { ActivityIcon } from "lucide-react";

import { definePlugin } from "@kilo-desktop/kernel";
import { RightSidebarPanel, SettingsSection } from "@kilo-desktop/plugin-shell/contracts";

import { DiagnosticsPanel } from "./diagnostics/DiagnosticsPanel";
import { DiagnosticsSettings } from "./DiagnosticsSettings";
import { DIAGNOSTICS_VISIBLE_STORAGE_KEY, diagnosticsVisibility } from "./visibility";

/**
 * kilo.developer's renderer entry: Diagnostics as a panel in the shell's right
 * sidebar (hidden until enabled in Settings → Developer → Diagnostics), behind
 * the `developer` flag (its manifest `when`). The Developer settings category
 * and the flags it declares are manifest-only.
 */
export const developerWebEntry = definePlugin({
	register(sdk) {
		const syncVisibility = () =>
			sdk.context.set("diagnostics-visible", diagnosticsVisibility.current);
		diagnosticsVisibility.load();
		syncVisibility();
		sdk.onDispose(diagnosticsVisibility.subscribe(syncVisibility));
		if (typeof window !== "undefined") {
			const onStorage = (event: StorageEvent) => {
				if (event.key === null || event.key === DIAGNOSTICS_VISIBLE_STORAGE_KEY) {
					diagnosticsVisibility.load();
				}
			};
			window.addEventListener("storage", onStorage);
			sdk.onDispose(() => window.removeEventListener("storage", onStorage));
		}
		sdk.extensions.implement(RightSidebarPanel, "diagnostics", {
			component: DiagnosticsPanel,
			icon: ActivityIcon,
		});
		sdk.extensions.implement(SettingsSection, "diagnostics", {
			component: DiagnosticsSettings,
			icon: ActivityIcon,
		});
	},
});
