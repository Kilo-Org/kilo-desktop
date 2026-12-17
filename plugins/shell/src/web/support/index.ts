import { KernelCommand, type DomainObjectContext, type PluginSdk } from "@kilo-desktop/kernel";
import { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { SupportRow, type ShellWindow } from "../../contracts";
import { KiloConfigRow } from "./KiloConfigRow";
import { noticeServerFailures } from "./server-failure-notice";

export { MovedToV2Dialog } from "./MovedToV2Dialog";

/**
 * Support for the Kilo server: where the user's Kilo config lives (About →
 * Support), a notice while the server is down, the command restarting it and
 * the blocking modal once this computer has moved to Kilo v2.
 */
export function activateSupport(
	sdk: PluginSdk,
	windowCtx?: DomainObjectContext<typeof ShellWindow>,
): void {
	sdk.extensions.implement(SupportRow, "kilo-config", KiloConfigRow);
	sdk.extensions.implement(KernelCommand, "restart-server", () =>
		sdk.domainObjects.get(KiloServer)?.methods.restart(undefined),
	);
	if (!sdk.context.get("kernel/secondaryWindow")) noticeServerFailures(windowCtx ?? sdk);
}
