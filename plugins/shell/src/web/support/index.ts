import { KernelCommand, type PluginSdk } from "@kilo-desktop/kernel";
import { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { SupportRow } from "../../contracts";
import { KiloConfigRow } from "./KiloConfigRow";
import { noticeServerFailures } from "./server-failure-notice";

export { MovedToV2Dialog } from "./MovedToV2Dialog";

/**
 * Support for the Kilo server: where the user's Kilo config lives (About →
 * Support), a notice while the server is down, the command restarting it and
 * the blocking modal once this computer has moved to Kilo v2.
 */
export function activateSupport(sdk: PluginSdk): void {
	sdk.extensions.implement(SupportRow, "kilo-config", KiloConfigRow);
	sdk.extensions.implementWith(KernelCommand, "restart-server", (ctx) => {
		// The notice offers this command, so the command owns it.
		if (!ctx.context.get("kernel/secondaryWindow")) noticeServerFailures(ctx);
		return () => ctx.domainObjects.get(KiloServer)?.methods.restart(undefined);
	});
}
