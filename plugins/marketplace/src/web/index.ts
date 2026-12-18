import { definePlugin } from "@kilo-desktop/kernel";
import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";
import { WorkspaceSettingsPage } from "@kilo-desktop/plugin-work-sessions/contracts";
import { PlugIcon, StoreIcon } from "lucide-react";

import { MARKETPLACE_SETTINGS_SECTION } from "../contracts/index";
import { MarketplaceSettings } from "./MarketplaceSettings";
import { WorkspaceTools } from "./WorkspaceTools";

export { MarketplaceSettings } from "./MarketplaceSettings";

/** kilo.marketplace's renderer entry: the Agent Behavior settings section and a workspace's Tools page. */
export const marketplaceWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(SettingsSection, MARKETPLACE_SETTINGS_SECTION, {
			component: MarketplaceSettings,
			icon: StoreIcon,
		});
		sdk.extensions.implement(WorkspaceSettingsPage, "tools", {
			component: WorkspaceTools,
			icon: PlugIcon,
		});
	},
});
