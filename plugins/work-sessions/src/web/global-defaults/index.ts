import { BookOpenIcon, CpuIcon, ShieldCheckIcon } from "lucide-react";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";

import { GlobalInstructions, GlobalModels, GlobalPermissions } from "./GlobalDefaultsPages";

/** AI settings inherited by workspaces unless overridden. */
export function activateGlobalDefaults(sdk: PluginSdk): void {
	sdk.extensions.implement(SettingsSection, "memory", {
		component: GlobalInstructions,
		icon: BookOpenIcon,
	});
	sdk.extensions.implement(SettingsSection, "models", { component: GlobalModels, icon: CpuIcon });
	sdk.extensions.implement(SettingsSection, "permissions", {
		component: GlobalPermissions,
		icon: ShieldCheckIcon,
	});
}
