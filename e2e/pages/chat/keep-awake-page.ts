import {
	click,
	expectElementToHaveAttribute,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";
import type { ElectronApplication } from "@playwright/test";

import { runFromCommandPalette } from "../shell/command-palette.js";

export class KeepAwakePage {
	readonly #app: ElectronApplication;

	constructor(app: ElectronApplication) {
		this.#app = app;
	}

	private readonly toggle = () => getLocatorByTestId("session-list-keep-awake");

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

	async turnOffFromPaletteIfEnabled(): Promise<void> {
		const toggle = this.toggle();
		if (!(await toggle.isVisible()) || (await toggle.getAttribute("aria-pressed")) !== "true") {
			return;
		}
		await this.turnOffFromPalette();
		await this.verifyState("off");
	}

	async verifyState(state: "off" | "armed" | "active"): Promise<void> {
		await expectElementToHaveAttribute(this.toggle(), "data-keep-awake-state", state, {
			message: `The Keep Awake control should show ${state}`,
		});
		await expectElementToHaveAttribute(this.toggle(), "aria-pressed", String(state !== "off"), {
			message: `The Keep Awake control should reflect the opt-in when ${state}`,
		});
	}
}
