import { LayersIcon } from "lucide-react";

import { definePlugin } from "@kilo-desktop/kernel";
import { RightSidebarPanel, SettingsSection } from "@kilo-desktop/plugin-shell/contracts";

import { ConfigExplorerPanel } from "./ConfigExplorerPanel";
import { ConfigExplorerSettings } from "./ConfigExplorerSettings";
import { CONFIG_EXPLORER_VISIBLE_STORAGE_KEY, configExplorerVisibility } from "./visibility";

/**
 * kilo.config-explorer's renderer entry: contributes Config Explorer as a
 * panel in the shell's right sidebar (hidden until enabled in Settings →
 * Developer → Config Explorer), behind the `developer` flag.
 */
export const configExplorerWebEntry = definePlugin({
	register(sdk) {
		const syncVisibility = () => sdk.context.set("visible", configExplorerVisibility.current);
		configExplorerVisibility.load();
		syncVisibility();
		sdk.onDispose(configExplorerVisibility.subscribe(syncVisibility));
		if (typeof window !== "undefined") {
			const onStorage = (event: StorageEvent) => {
				if (event.key === null || event.key === CONFIG_EXPLORER_VISIBLE_STORAGE_KEY) {
					configExplorerVisibility.load();
				}
			};
			window.addEventListener("storage", onStorage);
			sdk.onDispose(() => window.removeEventListener("storage", onStorage));
		}
		sdk.extensions.implement(RightSidebarPanel, "config-explorer", {
			component: ConfigExplorerPanel,
			icon: LayersIcon,
		});
		sdk.extensions.implement(SettingsSection, "config-explorer", {
			component: ConfigExplorerSettings,
			icon: LayersIcon,
		});
	},
});
