import type { ComponentType } from "react";

import { defineExtensionPoint, implementation, type PluginDefinitions } from "@kilo-desktop/kernel";

/**
 * kilo.developer's public surface: the Developer settings category, its Tools
 * page, and the `tool-row` extension point for developer tools shown there.
 */
export const DEVELOPER_PLUGIN_ID = "kilo.developer";

/** The Developer category's contribution key, for a section's `category`. */
export const DEVELOPER_SETTINGS_CATEGORY = "kilo.developer/developer";

/** The Tools page's contribution key, for `kilo.shell/setting`'s `section`. */
export const DEVELOPER_TOOLS_SETTINGS_SECTION = "kilo.developer/tools";

/** The `kernel/flag` the whole plugin runs behind (its manifest `when`); it declares it itself. */
export const DEVELOPER_FLAG = "developer";

/**
 * A row in Settings → Developer → Tools, typically toggling a developer panel
 * in the right sidebar, ordered by `priority` (higher first).
 */
export const DeveloperToolRow = defineExtensionPoint({
	id: "kilo.developer/tool-row",
	kind: "additive",
	description: "A row in Settings → Developer → Tools.",
	implementation: implementation<ComponentType>("renderer"),
});

export const DEVELOPER_DEFINITIONS: PluginDefinitions = {
	extensionPoints: [DeveloperToolRow],
};
