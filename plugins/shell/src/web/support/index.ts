import {
	KernelCommand,
	KernelOs,
	type DomainObjectContext,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { SupportRow, type ShellWindow } from "../../contracts";
import { KiloConfigRow } from "./KiloConfigRow";
import { noticeServerFailures, V1_RESTORE_STEPS_URL } from "./server-failure-notice";

/**
 * Support for the Kilo server: where the user's Kilo config lives (About →
 * Support), a notice while the server is down, the command restarting it and
 * the one opening the steps back to Kilo v1 once this computer has moved to v2.
 */
export function activateSupport(
	sdk: PluginSdk,
	windowCtx?: DomainObjectContext<typeof ShellWindow>,
): void {
	sdk.extensions.implement(SupportRow, "kilo-config", KiloConfigRow);
	sdk.extensions.implement(KernelCommand, "restart-server", () =>
		sdk.domainObjects.get(KiloServer)?.methods.restart(undefined),
	);
	sdk.extensions.implement(KernelCommand, "open-v1-restore-steps", () =>
		sdk.domainObjects.get(KernelOs)?.methods.openExternal({ url: V1_RESTORE_STEPS_URL }),
	);
	if (!sdk.context.get("kernel/secondaryWindow")) noticeServerFailures(windowCtx ?? sdk);
}
