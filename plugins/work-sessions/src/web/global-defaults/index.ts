import { SlidersHorizontalIcon } from "lucide-react";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";

import { GlobalDefaultsSettings } from "./GlobalDefaultsSettings";

/** Settings → Global Defaults: what every workspace inherits until it sets its own. */
export function activateGlobalDefaults(sdk: PluginSdk): void {
	sdk.extensions.implement(SettingsSection, "global-defaults", {
		component: GlobalDefaultsSettings,
		icon: SlidersHorizontalIcon,
	});
}
