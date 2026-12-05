import { BrushCleaningIcon } from "lucide-react";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";

import { CleanupSection } from "../../contracts";
import { AutoArchiveSettings } from "./AutoArchiveSettings";
import { CleanupSettings } from "./CleanupSettings";

/**
 * Settings → Cleanup: hosts `kilo.work-sessions/cleanup-section`
 * contributions and ships the Sessions section (automatic archiving).
 */
export function activateAutoArchiveSettings(sdk: PluginSdk): void {
	sdk.extensions.implement(SettingsSection, "cleanup", {
		component: CleanupSettings,
		icon: BrushCleaningIcon,
	});
	sdk.extensions.implement(CleanupSection, "sessions", AutoArchiveSettings);
}
