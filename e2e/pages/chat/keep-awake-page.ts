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
		await this.#app.evaluate(({ dialog }) => {
			const original = dialog.showMessageBox.bind(dialog);
			dialog.showMessageBox = (
				...args:
					| [options: Electron.MessageBoxOptions]
					| [window: Electron.BaseWindow, options: Electron.MessageBoxOptions]
			) => {
				const options = args.length === 2 ? args[1] : args[0];
				if (options.message !== "Turn on Keep Awake?") {
					return args.length === 2 ? original(args[0], args[1]) : original(args[0]);
				}
				dialog.showMessageBox = original;
				return Promise.resolve({
					response: options.buttons?.indexOf("Turn On") ?? -1,
					checkboxChecked: false,
				});
			};
		});
		await click(this.toggle());
	}

	async turnOffFromPalette(): Promise<void> {
		await runFromCommandPalette("kilo.chat/toggle-keep-awake");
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
