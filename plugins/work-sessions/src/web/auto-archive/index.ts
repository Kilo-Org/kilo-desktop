import { ArchiveIcon } from "lucide-react";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";

import { AutoArchiveSettings } from "./AutoArchiveSettings";

/** Settings → Sessions: the rules that archive work sessions automatically (applied in main). */
export function activateAutoArchiveSettings(sdk: PluginSdk): void {
	sdk.extensions.implement(SettingsSection, "sessions", {
		component: AutoArchiveSettings,
		icon: ArchiveIcon,
	});
}
