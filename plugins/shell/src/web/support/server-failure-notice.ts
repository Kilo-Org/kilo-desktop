import type { DomainObjectAccess, PluginSdk } from "@kilo-desktop/kernel";
import { KiloServer, type ServerStatus } from "@kilo-desktop/plugin-core/contracts";

import { Notifications, type NotificationContent } from "../../contracts";

const NOTICE_ID = "server-failure";

/** The command the notice's Restart action runs. */
export const RESTART_SERVER_COMMAND = "kilo.shell/restart-server";

/** The command the moved-to-v2 notice's action runs. */
export const OPEN_V1_RESTORE_STEPS_COMMAND = "kilo.shell/open-v1-restore-steps";

/** Kilo's written steps for going back to Kilo v1 after a move to v2. */
export const V1_RESTORE_STEPS_URL = "https://kilo.ai/docs/getting-started/restore-v1";

type FailedStatus = ServerStatus & { readonly status: "error" };

/**
 * What the notice says. A Kilo v1 CLI that refuses to run because this
 * computer has moved to Kilo v2 gets the agreed "moved to v2" message and the
 * restore steps; a restart can't help until the user goes back to v1.
 */
function noticeFor(status: FailedStatus): NotificationContent & { readonly detail?: string } {
	const detail = status.detail ? { detail: status.detail } : {};
	if (status.reason === "moved-to-v2") {
		return {
			level: "error",
			title: "You've moved to v2, please update",
			description:
				"This computer has moved to Kilo v2, and this version of Kilo Desktop still runs Kilo v1. To go back to Kilo v1, follow the restore steps.",
			...detail,
			action: { label: "Open restore steps", command: OPEN_V1_RESTORE_STEPS_COMMAND },
		};
	}
	return {
		level: "error",
		title: "Kilo isn't running",
		...(status.message ? { description: status.message } : {}),
		...detail,
		action: { label: "Restart", command: RESTART_SERVER_COMMAND },
	};
}

/**
 * Says when the Kilo server stops working: one notice, posted from the main
 * window (notices show in every window), replaced on each failure and
 * dismissed once the server is running again. Starting normally shows
 * nothing. Without kilo.shell's notifications (a browser build) it stays quiet.
 */
export function noticeServerFailures(
	sdk: Pick<PluginSdk, "logger" | "onDispose"> & { readonly domainObjects: DomainObjectAccess },
): void {
	let posted = false;
	const notifications = () => sdk.domainObjects.get(Notifications);
	const report = (failure: Promise<unknown>) =>
		failure.catch((error: unknown) => sdk.logger.warn("Could not update the Kilo notice", error));

	const show = (status: ServerStatus) => {
		if (status.status === "ready" && posted) {
			posted = false;
			const handle = notifications();
			if (handle) void report(handle.methods.dismiss({ id: NOTICE_ID }));
			return;
		}
		if (status.status !== "error") return;
		const handle = notifications();
		if (!handle) return;
		posted = true;
		void report(
			handle.methods.post({ id: NOTICE_ID, ...noticeFor({ ...status, status: "error" }) }),
		);
	};

	let stop: (() => void) | undefined;
	sdk.domainObjects.track(KiloServer, {
		added(server) {
			show(server.getState());
			stop = server.subscribe(show);
		},
		removed() {
			stop?.();
			stop = undefined;
		},
	});
	sdk.onDispose(() => stop?.());
}
