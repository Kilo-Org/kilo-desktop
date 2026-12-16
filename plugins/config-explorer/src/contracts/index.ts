import { z } from "zod";

import { defineDomainObject, method, type PluginDefinitions } from "@kilo-desktop/kernel";
import {
	configInspectionSnapshotSchema,
	inspectConfigInputSchema,
} from "@kilo-desktop/plugin-core/contracts";

export const CONFIG_EXPLORER_PLUGIN_ID = "kilo.config-explorer";

/**
 * Main-process gateway for the Config Explorer renderer panel. Authorizes any
 * requested workspace folder against `kilo.work-sessions/workspaces` before
 * calling `kilo.core/config-inspection` from the main process.
 */
export const ConfigExplorerInspector = defineDomainObject({
	id: "kilo.config-explorer/inspector",
	home: "main",
	description:
		"Authorizes workspace directories and forwards read-only config inspection to kilo.core.",
	state: z.object({}),
	methods: {
		inspect: method(inspectConfigInputSchema, configInspectionSnapshotSchema),
	},
});

export const CONFIG_EXPLORER_DEFINITIONS: PluginDefinitions = {
	domainObjects: [ConfigExplorerInspector],
};
