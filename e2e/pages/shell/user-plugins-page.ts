import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

/** Settings → Plugins (kilo.shell over `kernel/plugins`), and the example user plugin's page. */
export class UserPluginsPage {
	private readonly toggle = () => getLocatorByTestId("user-plugins-enabled");
	private readonly pluginRow = (folder: string) => getLocatorByTestId(`user-plugin-${folder}`);
	private readonly pluginSwitch = (folder: string) =>
		this.pluginRow(folder).getByTestId("user-plugin-allowed");

	async open(): Promise<void> {
		await click(getLocatorByTestId("settings-section-user-plugins"));
		await expectElementToBeVisible(
			getLocatorByTestId("user-plugins-settings"),
			"Plugins settings should open from the settings navigation",
		);
	}

	async enable(): Promise<void> {
		await click(this.toggle());
		await expectElementToHaveAttribute(this.toggle(), "aria-checked", "true", {
			message: "User plugins should be on",
		});
	}

	async approve(folder: string): Promise<void> {
		await expectElementToHaveAttribute(this.pluginSwitch(folder), "aria-checked", "false", {
			message: `The "${folder}" plugin should be listed, disabled`,
		});
		await click(this.pluginSwitch(folder));
		await expectElementToContainText(this.pluginRow(folder), "Starts after restart", {
			message: `The "${folder}" plugin should start after a restart once approved`,
		});
		await expectElementToBeVisible(
			getLocatorByTestId("user-plugins-restart"),
			"Plugins settings should offer a restart",
		);
	}

	/** Enabled, with no status to report: no problem and nothing waiting for a restart. */
	async verifyActive(folder: string): Promise<void> {
		await expectElementToHaveAttribute(this.pluginSwitch(folder), "aria-checked", "true", {
			message: `The "${folder}" plugin should be enabled after the restart`,
		});
		await expectElementToBeHidden(this.pluginRow(folder).getByTestId("user-plugin-status"), {
			message: `The "${folder}" plugin should be active after the restart, with no status to report`,
		});
	}

	async openExamplePage(): Promise<void> {
		await click(getLocatorByTestId("settings-section-user-hello"));
		await expectElementToBeVisible(
			getLocatorByTestId("user-hello-page"),
			"The user plugin's settings page should render inside the app",
		);
	}

	async countOnce(): Promise<void> {
		await expectElementToContainText(getLocatorByTestId("user-hello-count"), "Counted 0 times", {
			message: "The user plugin's counter should start at zero",
		});
		await click(getLocatorByTestId("user-hello-increment"));
		await expectElementToContainText(getLocatorByTestId("user-hello-count"), "Counted 1 times", {
			message: "The user plugin's main entry should count the press",
		});
	}
}
