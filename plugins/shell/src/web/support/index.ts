import { KernelCommand, type PluginSdk } from "@kilo-desktop/kernel";
import { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { SupportRow } from "../../contracts";
import { KiloConfigRow } from "./KiloConfigRow";

export { MovedToV2Dialog } from "./MovedToV2Dialog";

/**
 * Support for the Kilo server: where the user's Kilo config lives (About →
 * Support), the command restarting it (`kilo.shell/server-alert`'s notice
 * offers it) and the blocking modal once this computer has moved to Kilo v2.
 */
export function activateSupport(sdk: PluginSdk): void {
	sdk.extensions.implement(SupportRow, "kilo-config", KiloConfigRow);
	sdk.extensions.implement(KernelCommand, "restart-server", () =>
		sdk.domainObjects.get(KiloServer)?.methods.restart(undefined),
	);
}
