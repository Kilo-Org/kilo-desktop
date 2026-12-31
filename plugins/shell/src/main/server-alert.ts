import type { DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import { KiloServer, type ServerStatus } from "@kilo-desktop/plugin-core/contracts";

import { Notifications, RESTART_SERVER_COMMAND, ServerAlert } from "../contracts";

const NOTICE_ID = "server-failure";

/**
 * Tells the person when the Kilo server stops working: one notice, replaced
 * on each failure, until the server runs again. Starting and stopping
 * normally raise nothing, and neither does `moved-to-v2`, which has its own
 * blocking dialog. A restart in progress leaves the notice up. In main, so
 * there is one alert however many windows are open.
 */
export function provideServerAlert(sdk: PluginSdk): void {
	sdk.domainObjects.provide(ServerAlert, (ctx) => {
		const notifications = () => ctx.domainObjects.get(Notifications);
		const report = (change: Promise<unknown> | undefined) =>
			void change?.catch((error: unknown) =>
				ctx.logger.warn("Could not update the Kilo notice", error),
			);

		const clear = () => {
			if (!ctx.state.raised) return;
			ctx.setState({ raised: false });
			report(notifications()?.methods.dismiss({ id: NOTICE_ID }));
		};
		const raise = ({ message, detail }: ServerStatus) => {
			ctx.setState({ raised: true });
			report(
				notifications()?.methods.post({
					id: NOTICE_ID,
					level: "error",
					title: "Kilo isn't running",
					...(message ? { description: message } : {}),
					...(detail ? { detail } : {}),
					action: { label: "Restart", command: RESTART_SERVER_COMMAND },
				}),
			);
		};
		const follow = (status: ServerStatus) => {
			if (status.status === "ready" || status.reason === "moved-to-v2") clear();
			else if (status.status === "error") raise(status);
		};

		return {
			initialState: { raised: false },
			methods: {},
			start() {
				let stop: (() => void) | undefined;
				ctx.domainObjects.track(KiloServer, {
					added(server: DomainObjectHandle<typeof KiloServer>) {
						follow(server.getState());
						stop = server.subscribe(follow);
					},
					removed: () => stop?.(),
				});
			},
		};
	});
}
