import {
	KERNEL_OWNER,
	KernelError,
	type DomainObjectCaller,
	type PluginEntry,
} from "@kilo-desktop/kernel";
import { KiloConfigInspection } from "@kilo-desktop/plugin-core/contracts";
import { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";

import { CONFIG_EXPLORER_PLUGIN_ID, ConfigExplorerInspector } from "../contracts";

function assertAuthorizedCaller(caller: DomainObjectCaller): void {
	if (caller.pluginId === CONFIG_EXPLORER_PLUGIN_ID) return;
	if (caller.pluginId === KERNEL_OWNER && caller.process === "main") return;
	throw new KernelError("PERMISSION_DENIED", "Only kilo.config-explorer can inspect config.");
}

export const configExplorerMainEntry: PluginEntry = {
	register(sdk) {
		sdk.domainObjects.provide(ConfigExplorerInspector, (ctx) => ({
			initialState: {},
			methods: {
				inspect: async (input, caller) => {
					assertAuthorizedCaller(caller);

					if (input?.directory !== undefined) {
						const workspaces = ctx.domainObjects.get(Workspaces);
						if (!workspaces) {
							throw new KernelError("UNAVAILABLE", "Workspaces are unavailable.");
						}
						const { allowed } = await workspaces.methods.authorize({
							path: input.directory,
							rule: "folder",
						});
						if (!allowed) {
							throw new KernelError(
								"PERMISSION_DENIED",
								"Directory is not an authorized workspace folder.",
							);
						}
					}

					const coreInspection = ctx.domainObjects.get(KiloConfigInspection);
					if (!coreInspection) {
						throw new KernelError("UNAVAILABLE", "Kilo core config inspection is unavailable.");
					}
					return coreInspection.methods.inspect(input);
				},
			},
		}));
	},
};
