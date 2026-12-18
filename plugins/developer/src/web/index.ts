import { ActivityIcon, WrenchIcon } from "lucide-react";

import { definePlugin } from "@kilo-desktop/kernel";
import { RightSidebarPanel, SettingsSection } from "@kilo-desktop/plugin-shell/contracts";

import { DeveloperToolRow } from "../contracts";
import { DeveloperToolsSettings } from "./DeveloperToolsSettings";
import { DiagnosticsPanel } from "./diagnostics/DiagnosticsPanel";
import { DiagnosticsToolRow } from "./DiagnosticsToolRow";
import { DIAGNOSTICS_VISIBLE_STORAGE_KEY, diagnosticsVisibility } from "./visibility";

/**
 * kilo.developer's renderer entry: the Developer → Tools settings page and
 * Diagnostics as a panel in the shell's right sidebar (hidden until enabled in
 * Settings → Developer → Tools), behind the `developer` flag (its manifest
 * `when`). The Developer settings category and the flags it declares are
 * manifest-only.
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
		sdk.extensions.implement(SettingsSection, "tools", {
			component: DeveloperToolsSettings,
			icon: WrenchIcon,
		});
		sdk.extensions.implement(DeveloperToolRow, "diagnostics", DiagnosticsToolRow);
	},
});
