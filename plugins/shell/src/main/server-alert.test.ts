import { afterEach, describe, expect, it } from "vitest";

import { definePlugin, KernelError, type DomainObjectProvider } from "@kilo-desktop/kernel";
import { createMainKernel, type MainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost } from "@kilo-desktop/kernel/testing";
import {
	CORE_DEFINITIONS,
	KiloServer,
	type ServerStatus,
} from "@kilo-desktop/plugin-core/contracts";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";

import manifest from "../../plugin.json";
import { Notifications, ServerAlert, SHELL_DEFINITIONS } from "../contracts";
import { createShellMainEntry } from "./entry";

const NOTICE_KEY = "kilo.shell/server-failure";

let kernel: MainKernel | undefined;

afterEach(async () => {
	await kernel?.stop();
	kernel = undefined;
});

/** kilo.shell in main over a Kilo server whose status the test controls. */
async function boot(status: ServerStatus) {
	let server!: DomainObjectProvider<typeof KiloServer>;
	const unused = () => {
		throw new KernelError("UNAVAILABLE", "Not in this test.");
	};
	kernel = createMainKernel({
		host: createTestHost(),
		registrations: [
			{
				manifest: coreManifest,
				definitions: CORE_DEFINITIONS,
				entry: definePlugin({
					register(sdk) {
						server = sdk.domainObjects.provide(KiloServer, () => ({
							initialState: status,
							methods: {
								connect: unused,
								restart: unused,
								disposeInstance: unused,
								userConfigFile: unused,
							},
						}));
					},
				}),
			},
			{ manifest, definitions: SHELL_DEFINITIONS, entry: createShellMainEntry() },
		],
		hostServices: () => ({ storage: createMemoryStorage("/data/kilo.shell") }),
	});
	await kernel.start();
	const { domainObjects } = kernel.kernelSdk;
	return {
		setStatus: (next: ServerStatus) => server.setState(next),
		alert: () => domainObjects.get(ServerAlert)!.getState(),
		notifications: domainObjects.get(Notifications)!,
		notices: () => Object.values(domainObjects.get(Notifications)!.getState().notices),
	};
}

describe("server alert", () => {
	it("stays quiet while the server starts normally", async () => {
		const { setStatus, alert, notices } = await boot({ status: "starting" });

		setStatus({ status: "ready", version: "7.8.17" });

		expect(alert()).toEqual({ raised: false });
		expect(notices()).toEqual([]);
	});

	it("raises one notice on failure, replaces it on the next and clears once running", async () => {
		const { setStatus, alert, notices } = await boot({ status: "starting" });

		setStatus({ status: "error", message: "Exited unexpectedly.", detail: "Bad config" });
		await expect.poll(notices).toEqual([
			expect.objectContaining({
				id: NOTICE_KEY,
				level: "error",
				title: "Kilo isn't running",
				description: "Exited unexpectedly.",
				detail: "Bad config",
				action: { label: "Restart", command: "kilo.shell/restart-server" },
			}),
		]);
		expect(alert()).toEqual({ raised: true });

		setStatus({ status: "error", message: "Exited again." });
		await expect
			.poll(notices)
			.toEqual([expect.objectContaining({ id: NOTICE_KEY, description: "Exited again." })]);

		setStatus({ status: "ready", version: "7.8.17" });
		await expect.poll(notices).toEqual([]);
		expect(alert()).toEqual({ raised: false });
	});

	it("keeps the notice while the server restarts", async () => {
		const { setStatus, alert, notices } = await boot({ status: "error" });
		await expect.poll(notices).toHaveLength(1);

		setStatus({ status: "starting" });

		expect(alert()).toEqual({ raised: true });
		expect(notices()).toHaveLength(1);
	});

	it("leaves a computer that moved to v2 to its dialog, clearing an earlier notice", async () => {
		const { setStatus, alert, notices } = await boot({ status: "error" });
		await expect.poll(notices).toHaveLength(1);

		setStatus({ status: "error", reason: "moved-to-v2", message: "Moved to Kilo v2." });

		await expect.poll(notices).toEqual([]);
		expect(alert()).toEqual({ raised: false });
	});

	it("stays raised when the person dismisses the notice", async () => {
		const { alert, notices, notifications } = await boot({ status: "error" });
		await expect.poll(notices).toHaveLength(1);

		await notifications.methods.dismiss({ id: NOTICE_KEY });

		expect(notices()).toEqual([]);
		expect(alert()).toEqual({ raised: true });
	});
});
