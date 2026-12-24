import { definePlugin } from "@kilo-desktop/kernel";
import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";
import { WorkspaceSettingsPage } from "@kilo-desktop/plugin-work-sessions/contracts";
import { PlugIcon } from "lucide-react";

import { MARKETPLACE_SETTINGS_SECTION } from "../contracts/index";
import { MarketplaceSettings } from "./MarketplaceSettings";
import { WorkspaceTools } from "./WorkspaceTools";

export { MarketplaceSettings } from "./MarketplaceSettings";

/** Tools & Skills in app and workspace settings. */
export const marketplaceWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(SettingsSection, MARKETPLACE_SETTINGS_SECTION, {
			component: MarketplaceSettings,
			icon: PlugIcon,
		});
		sdk.extensions.implement(WorkspaceSettingsPage, "tools", {
			component: WorkspaceTools,
			icon: PlugIcon,
		});
	},
});
