import { PuzzleIcon } from "lucide-react";

import type { PluginSdk } from "@kilo-desktop/kernel";

import { SettingsSection } from "../../contracts";
import { UserPluginsSettings } from "./UserPluginsSettings";

/** Settings → Plugins, over `kernel/plugins`' user plugins. */
export function activateUserPlugins(sdk: PluginSdk): void {
	sdk.extensions.implement(SettingsSection, "user-plugins", {
		component: UserPluginsSettings,
		icon: PuzzleIcon,
	});
}
