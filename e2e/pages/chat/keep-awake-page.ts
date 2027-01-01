import {
	click,
	expect,
	expectElementToBeHidden,
	expectElementToHaveAttribute,
	expectElementToHaveText,
	fill,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";
import type { ElectronApplication } from "@playwright/test";

import type { AppShellPage } from "../shell/app-shell.js";
import { runFromCommandPalette } from "../shell/command-palette.js";
import { SettingsPage } from "../shell/settings-page.js";

const STATUS_TEXT = {
	off: "Off",
	armed: "On, waiting for work",
	active: "Active, preventing idle sleep",
};

export class KeepAwakePage {
	readonly #app: ElectronApplication;
	readonly #shell: AppShellPage;
	readonly #settings = new SettingsPage();

	constructor(app: ElectronApplication, shell: AppShellPage) {
		this.#app = app;
		this.#shell = shell;
	}

	private readonly toggle = () => getLocatorByTestId("keep-awake-switch");

	async verifyNotInWorkSessionSidebar(): Promise<void> {
		await expectElementToBeHidden(getLocatorByTestId("session-list-keep-awake"), {
			message: "The work-session sidebar should no longer offer Keep Awake",
		});
	}

	async open(): Promise<void> {
		await this.#shell.openSettingsIfClosed();
		await click(getLocatorByTestId("settings-section-keep-awake"));
	}

	async openFromSearch(): Promise<void> {
		await this.#shell.openSettingsIfClosed();
		await fill(getLocatorByTestId("settings-search"), "sleep");
		await click(getLocatorByTestId("settings-result-kilo.chat/prevent-idle-sleep"));
		await expect(this.toggle(), "Settings search should focus the Keep Awake switch").toBeFocused();
	}

	async closeIfOpen(): Promise<void> {
		await this.#settings.returnToAppIfOpen();
	}

	async turnOn(): Promise<void> {
		// Playwright cannot press buttons in an OS dialog. Intercept only this one,
		// leaving all other native methods, including the actual sleep blocker, real.
		const restore = await this.#app.evaluateHandle(({ dialog }) => {
			const original = dialog.showMessageBox;
			const showMessageBox = original.bind(dialog);
			const intercept = (
				...args:
					| [options: Electron.MessageBoxOptions]
					| [window: Electron.BaseWindow, options: Electron.MessageBoxOptions]
			) => {
				const options = args.length === 2 ? args[1] : args[0];
				if (options.message !== "Turn on Keep Awake?") {
					return args.length === 2 ? showMessageBox(args[0], args[1]) : showMessageBox(args[0]);
				}
				dialog.showMessageBox = original;
				return Promise.resolve({
					response: options.buttons?.indexOf("Turn On") ?? -1,
					checkboxChecked: false,
				});
			};
			dialog.showMessageBox = intercept;
			return () => {
				if (dialog.showMessageBox === intercept) dialog.showMessageBox = original;
			};
		});
		try {
			await click(this.toggle());
			// The renderer requests confirmation asynchronously after the click.
			await this.verifyState("armed");
		} finally {
			try {
				await restore.evaluate((restoreDialog) => restoreDialog());
			} finally {
				await restore.dispose();
			}
		}
	}

	async turnOffFromPalette(): Promise<void> {
		await runFromCommandPalette("kilo.chat/toggle-keep-awake");
	}

	async reset(): Promise<void> {
		try {
			await this.open();
			if ((await this.toggle().getAttribute("aria-checked")) === "true") {
				await click(this.toggle());
				await this.verifyState("off");
			}
		} finally {
			await this.closeIfOpen();
		}
	}

	async verifyState(state: keyof typeof STATUS_TEXT): Promise<void> {
		await expectElementToHaveText(getLocatorByTestId("keep-awake-status"), STATUS_TEXT[state], {
			message: `The Keep Awake control should show ${state}`,
		});
		await expectElementToHaveAttribute(this.toggle(), "aria-checked", String(state !== "off"), {
			message: `The Keep Awake control should reflect the opt-in when ${state}`,
		});
	}
}
