import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { definePlugin, KernelError, KernelOs, type PluginEntry } from "@kilo-desktop/kernel";
import { createPluginHost, type PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import {
	CORE_DEFINITIONS,
	KiloServer,
	type ServerStatus,
	type UserConfigFile,
} from "@kilo-desktop/plugin-core/contracts";

import shellManifest from "../../../plugin.json";
import {
	Notifications,
	RESTART_SERVER_COMMAND,
	SHELL_DEFINITIONS,
	SupportRow,
	type NotificationContent,
} from "../../contracts";
import { activateSupport } from "./index";

const CONFIG_PATH = "/Users/me/.config/kilo/kilo.jsonc";

let host: PluginHost | undefined;

afterEach(async () => {
	await host?.dispose();
	host = undefined;
});

interface BootOptions {
	readonly status?: ServerStatus;
	readonly userConfigFile?: () => UserConfigFile;
	readonly showItemInFolder?: () => void;
}

/** The support area over a kilo.core server and kilo.shell notifications the test provides. */
async function bootSupport(options: BootOptions = {}) {
	const restart = vi.fn();
	const status: ServerStatus = options.status ?? { status: "ready", version: "7.8.17" };
	const toasts: NotificationContent[] = [];

	const coreMain: PluginEntry = definePlugin({
		register(sdk) {
			sdk.domainObjects.provide(KiloServer, () => ({
				initialState: status,
				methods: {
					connect: () => {
						throw new KernelError("UNAVAILABLE", "Not in this test.");
					},
					restart,
					disposeInstance: () => {},
					userConfigFile: options.userConfigFile ?? (() => ({ path: CONFIG_PATH, exists: true })),
				},
			}));
		},
	});
	const shellMain: PluginEntry = definePlugin({
		register(sdk) {
			sdk.domainObjects.provide(Notifications, () => ({
				initialState: { notices: {} },
				methods: {
					toast: (content) => void toasts.push(content),
					post: ({ id }) => id ?? "",
					dismiss: () => {},
				},
			}));
		},
	});

	host = await createPluginHost(
		[
			{ manifest: coreManifest, definitions: CORE_DEFINITIONS, main: coreMain },
			{
				manifest: shellManifest,
				definitions: SHELL_DEFINITIONS,
				main: shellMain,
				web: definePlugin({ register: activateSupport }),
			},
		],
		{ host: { desktop: true } },
	);
	const showItemInFolder = vi.fn(options.showItemInFolder ?? (() => {}));
	host.main.kernelSdk.domainObjects.provide(KernelOs, () => ({
		initialState: {},
		methods: {
			openExternal: () => true,
			showItemInFolder,
			showLogs: () => ({ revealed: true }),
			logFilePath: () => "/logs/main.log",
		},
	}));
	return {
		host,
		restart,
		toasts,
		showItemInFolder,
	};
}

describe("Restart Kilo", () => {
	it("restarts the server", async () => {
		const { host, restart } = await bootSupport({ status: { status: "error" } });

		await host.renderer.commands.execute(RESTART_SERVER_COMMAND);

		await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
	});
});

describe("About → Support Kilo config", () => {
	it("shows where the user's Kilo config lives and reveals it", async () => {
		const { host, showItemInFolder } = await bootSupport();
		host.renderSlot(SupportRow);

		const row = page.getByTestId("about-global-kilo-config");
		await expect.element(row.getByText(CONFIG_PATH, { exact: true })).toBeVisible();
		await page.getByTestId("about-show-global-kilo-config").click();

		await vi.waitFor(() =>
			expect(showItemInFolder).toHaveBeenCalledWith({ path: CONFIG_PATH }, expect.anything()),
		);
	});

	it("says when there is no config file yet and offers nothing to reveal", async () => {
		const { host } = await bootSupport({
			userConfigFile: () => ({ path: CONFIG_PATH, exists: false }),
		});
		host.renderSlot(SupportRow);

		await expect
			.element(page.getByText("No global config file has been created yet."))
			.toBeInTheDocument();
		await expect.element(page.getByTestId("about-show-global-kilo-config")).toBeDisabled();
	});

	it("reports when the file manager cannot show the config", async () => {
		const { host, toasts } = await bootSupport({
			showItemInFolder: () => {
				throw new KernelError("BUSINESS", "Finder is unavailable.");
			},
		});
		host.renderSlot(SupportRow);

		await expect.element(page.getByTestId("about-show-global-kilo-config")).toBeEnabled();
		await page.getByTestId("about-show-global-kilo-config").click();

		await vi.waitFor(() =>
			expect(toasts).toEqual([
				expect.objectContaining({
					level: "error",
					title: "Could not show the Kilo config file",
					description: "Finder is unavailable.",
				}),
			]),
		);
	});

	it("explains when the config location cannot be found", async () => {
		const { host } = await bootSupport({
			userConfigFile: () => {
				throw new KernelError("BUSINESS", "Your home folder could not be found.");
			},
		});
		host.renderSlot(SupportRow);

		await expect
			.element(page.getByText("Your home folder could not be found."))
			.toBeInTheDocument();
		await expect.element(page.getByTestId("about-show-global-kilo-config")).toBeDisabled();
	});
});
