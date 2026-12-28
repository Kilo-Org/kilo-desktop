import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
	KernelError,
	KernelOs,
	KernelUpdater,
	type DomainObjectProvider,
	type UpdaterState,
} from "@kilo-desktop/kernel";
import { KiloServer, type ServerStatus } from "@kilo-desktop/plugin-core/contracts";
import { toast } from "@kilo-desktop/ui/components/sonner";

import { Main } from "../../contracts";
import { contributor, renderShell } from "../../testing";
import { STABLE_DOWNLOADS_URL } from "../updates/awaitingStable";
import { V1_RESTORE_STEPS_URL } from "./MovedToV2Dialog";

const MOVED_STATUS: ServerStatus = {
	status: "error",
	reason: "moved-to-v2",
	message: "Kilo v1 stopped because this computer has moved to Kilo v2.",
	detail:
		"You've moved to v2, please update\nYour Kilo v1 backup folder: /Users/me/.local/share/kilo-legacy-v1",
};

const IDLE_UPDATER_STATE: UpdaterState = {
	enabled: true,
	status: "idle",
	track: "stable",
	installedTrack: "stable",
	currentVersion: "1.2.2",
	availableVersion: null,
	downloadedVersion: null,
	downloadUrl: null,
	checkedAt: null,
	message: null,
	releaseNotes: [],
};

interface HarnessOptions {
	readonly status?: ServerStatus;
	readonly updaterState?: UpdaterState | null;
	readonly restart?: () => void | Promise<void>;
}

async function bootMovedToV2Shell(options: HarnessOptions = {}) {
	let setStatus: (status: ServerStatus) => void = () => {};
	const restart = vi.fn(options.restart ?? (() => {}));
	const openExternal = vi.fn((_url: string) => true);
	const check = vi.fn(async () => ({
		accepted: true,
		state: { ...(options.updaterState ?? IDLE_UPDATER_STATE), status: "up-to-date" as const },
	}));
	const install = vi.fn(async () => ({
		accepted: true,
		state: options.updaterState ?? IDLE_UPDATER_STATE,
	}));

	const home = contributor(
		"acme.home",
		{ "kilo.shell/main": [{ id: "home", title: "Sessions" }] },
		(sdk) => {
			sdk.extensions.implement(Main, "home", { component: () => <div>Home body</div> });
		},
	);

	const shell = await renderShell([home], {
		desktop: true,
		core(sdk) {
			sdk.context.set("termsAccepted", true);
			const server: DomainObjectProvider<typeof KiloServer> = sdk.domainObjects.provide(
				KiloServer,
				() => ({
					initialState: options.status ?? MOVED_STATUS,
					methods: {
						connect: () => {
							throw new KernelError("UNAVAILABLE", "Not in this test.");
						},
						restart,
						disposeInstance: () => {},
						userConfigFile: () => ({ path: "/Users/me/.config/kilo/kilo.jsonc", exists: false }),
					},
				}),
			);
			setStatus = (next) => server.setState(next);
		},
		beforeRender(main) {
			main.kernelSdk.domainObjects.provide(KernelOs, () => ({
				initialState: {},
				methods: {
					openExternal: ({ url }) => openExternal(url),
					showItemInFolder: () => {},
					showLogs: () => ({ revealed: true }),
					logFilePath: () => "/logs/main.log",
				},
			}));
			if (options.updaterState !== null) {
				const initial = options.updaterState ?? IDLE_UPDATER_STATE;
				const updater: DomainObjectProvider<typeof KernelUpdater> =
					main.kernelSdk.domainObjects.provide(KernelUpdater, () => ({
						initialState: initial,
						methods: {
							check: async () => {
								const result = await check();
								updater.setState(result.state);
								return result;
							},
							setTrack: () => ({ accepted: true, state: updater.state }),
							install: async () => {
								const result = await install();
								updater.setState(result.state);
								return result;
							},
						},
					}));
			}
		},
	});

	return {
		...shell,
		restart,
		openExternal,
		check,
		install,
		setStatus: (next: ServerStatus) => setStatus(next),
	};
}

afterEach(() => {
	toast.dismiss();
});

describe("MovedToV2Dialog", () => {
	it("blocks the window with a non-dismissible modal and posts no sidebar notice", async () => {
		await bootMovedToV2Shell();

		const dialog = page.getByTestId("moved-to-v2-dialog");
		await expect.element(dialog).toBeVisible();
		await expect
			.element(dialog.getByText("You've already started migrating to Kilo V2"))
			.toBeVisible();
		await expect
			.element(dialog.getByText(/Update Kilo Desktop to continue with Kilo V2\./))
			.toBeVisible();
		await expect.element(page.getByTestId("moved-to-v2-v1-notice")).toBeVisible();
		await expect
			.element(
				page
					.getByTestId("moved-to-v2-v1-notice")
					.getByText(/will no longer receive new features, bug fixes, or security updates/i),
			)
			.toBeVisible();
		await expect.element(page.getByTestId("moved-to-v2-restore-steps")).toBeVisible();
		await expect
			.element(page.getByTestId("shell-notice-kilo.shell/server-failure"))
			.not.toBeInTheDocument();

		// Escape and backdrop clicks do not close the gate.
		await userEvent.keyboard("{Escape}");
		await expect.element(dialog).toBeVisible();

		const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!;
		await page.elementLocator(backdrop).click({ position: { x: 4, y: 4 } });
		await expect.element(dialog).toBeVisible();
	});

	it("opens the restore steps without dismissing the modal and reports failures", async () => {
		const { openExternal } = await bootMovedToV2Shell();

		await page.getByTestId("moved-to-v2-restore-steps").click();
		await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(V1_RESTORE_STEPS_URL));
		await expect.element(page.getByTestId("moved-to-v2-dialog")).toBeVisible();

		openExternal.mockRejectedValueOnce(new KernelError("BUSINESS", "Browser unavailable."));
		await page.getByTestId("moved-to-v2-restore-steps").click();
		await expect.element(page.getByText("Could not open the restore steps")).toBeVisible();
	});

	it("retries Kilo and clears the modal once the server becomes ready", async () => {
		let finishRestart: (() => void) | undefined;
		const { setStatus, restart } = await bootMovedToV2Shell({
			restart: () =>
				new Promise<void>((resolve) => {
					finishRestart = resolve;
				}),
		});

		await page.getByTestId("moved-to-v2-retry").click();
		await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());

		// Keeps the modal open while restarting so it does not flicker.
		setStatus({ status: "starting" });
		await expect.element(page.getByTestId("moved-to-v2-dialog")).toBeVisible();
		await expect.element(page.getByTestId("moved-to-v2-retry")).toBeDisabled();

		setStatus({ status: "ready", version: "7.8.40" });
		finishRestart?.();
		await expect.element(page.getByTestId("moved-to-v2-dialog")).not.toBeInTheDocument();
	});

	it("checks for updates and offers a manual download fallback when up-to-date", async () => {
		const { check, openExternal } = await bootMovedToV2Shell();

		await page.getByTestId("moved-to-v2-update-check").click();
		await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
		await expect
			.element(page.getByTestId("moved-to-v2-update-status"))
			.toHaveTextContent("No newer version is available yet.");
		await expect.element(page.getByTestId("moved-to-v2-update-download")).toBeVisible();
		await page.getByTestId("moved-to-v2-update-download").click();
		await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(STABLE_DOWNLOADS_URL));
	});

	it("offers a manual download fallback when an update check fails", async () => {
		const failed: UpdaterState = {
			...IDLE_UPDATER_STATE,
			status: "error",
			message: "Could not reach the update server.",
		};
		const { openExternal } = await bootMovedToV2Shell({ updaterState: failed });

		await expect
			.element(page.getByTestId("moved-to-v2-update-status"))
			.toHaveTextContent("Could not reach the update server.");
		await expect.element(page.getByTestId("moved-to-v2-update-check")).toBeVisible();
		await page.getByTestId("moved-to-v2-update-download").click();
		await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(STABLE_DOWNLOADS_URL));
	});

	it("confirms via InstallUpdateDialog before restarting to install a downloaded update", async () => {
		const downloaded: UpdaterState = {
			...IDLE_UPDATER_STATE,
			status: "downloaded",
			availableVersion: "2.0.0",
			downloadedVersion: "2.0.0",
		};
		const { install } = await bootMovedToV2Shell({ updaterState: downloaded });

		await expect
			.element(page.getByTestId("moved-to-v2-update-status"))
			.toHaveTextContent("Version 2.0.0 is ready to install.");
		await page.getByTestId("moved-to-v2-update-install").click();
		const confirmDialog = page.getByRole("alertdialog");
		await expect.element(confirmDialog).toBeVisible();
		expect(install).not.toHaveBeenCalled();

		await confirmDialog.getByRole("button", { name: "Install and restart" }).click();
		await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
		await expect.element(confirmDialog).not.toBeInTheDocument();
	});

	it("offers Download Kilo Desktop V2 on platforms that download updates in the browser", async () => {
		const downloadUrl = "https://updates.example.com/kilo-desktop_2.0.0_amd64.deb";
		const available: UpdaterState = {
			...IDLE_UPDATER_STATE,
			status: "available",
			availableVersion: "2.0.0",
			downloadUrl,
		};
		const { openExternal } = await bootMovedToV2Shell({ updaterState: available });

		await expect
			.element(page.getByTestId("moved-to-v2-update-download"))
			.toHaveTextContent("Download Kilo Desktop V2");
		await page.getByTestId("moved-to-v2-update-download").click();
		await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(downloadUrl));
	});

	it("offers Download Kilo Desktop V2 when the updater is unavailable", async () => {
		const { openExternal } = await bootMovedToV2Shell({ updaterState: null });

		await expect.element(page.getByTestId("moved-to-v2-dialog")).toBeVisible();
		await expect.element(page.getByTestId("moved-to-v2-update-check")).not.toBeInTheDocument();
		await expect
			.element(page.getByTestId("moved-to-v2-update-download"))
			.toHaveTextContent("Download Kilo Desktop V2");
		await page.getByTestId("moved-to-v2-update-download").click();
		await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(STABLE_DOWNLOADS_URL));
		await expect.element(page.getByTestId("moved-to-v2-restore-steps")).toBeVisible();
		await expect.element(page.getByTestId("moved-to-v2-retry")).toBeVisible();
	});

	it("stays hidden when the server is ready or fails for another reason", async () => {
		const { setStatus } = await bootMovedToV2Shell({
			status: { status: "ready", version: "7.8.40" },
		});

		await expect.element(page.getByTestId("moved-to-v2-dialog")).not.toBeInTheDocument();

		setStatus({ status: "error", message: "Kilo server exited unexpectedly (exit code 1)." });
		await expect.element(page.getByTestId("shell-notice-kilo.shell/server-failure")).toBeVisible();
		await expect.element(page.getByTestId("moved-to-v2-dialog")).not.toBeInTheDocument();
	});
});
