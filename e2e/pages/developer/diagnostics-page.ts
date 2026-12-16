import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

/** Diagnostics in the shell's right sidebar (kilo.developer). */
export class DiagnosticsPage {
	private readonly developerGroup = () => getLocatorByTestId("settings-group-developer");
	private readonly settingsSection = () => getLocatorByTestId("settings-section-diagnostics");
	private readonly visibleToggle = () => getLocatorByTestId("diagnostics-visible-toggle");
	private readonly railIcon = () =>
		getLocatorByTestId("right-sidebar-panel-kilo.developer/diagnostics");
	private readonly panel = () => getLocatorByTestId("diagnostics-panel");
	private readonly closeButton = () => getLocatorByTestId("right-sidebar-close");
	private readonly identityPrimary = () => getLocatorByTestId("diagnostics-identity-primary");

	/** Verifies the right-sidebar icon is not shown until opted into in Settings. */
	async verifyIconHidden(): Promise<void> {
		await expectElementToBeHidden(
			this.railIcon(),
			"The Diagnostics icon should stay hidden from the right sidebar by default",
		);
	}

	/** Toggles Diagnostics from Settings → Developer → Diagnostics. Open Settings first. */
	async setEnabledInSettings(enabled: boolean): Promise<void> {
		await expectElementToBeVisible(
			this.developerGroup(),
			"Settings should list the Developer category",
		);
		await click(this.settingsSection());
		await expectElementToBeVisible(
			this.visibleToggle(),
			"Settings → Developer → Diagnostics should offer the visibility switch",
		);
		const target = String(enabled);
		const current = await this.visibleToggle().getAttribute("aria-checked");
		if (current !== target) await click(this.visibleToggle());
		await expectElementToHaveAttribute(this.visibleToggle(), "aria-checked", target, {
			message: `The Diagnostics toggle should be ${enabled ? "on" : "off"}`,
		});
	}

	/** Opens Diagnostics from its icon in the right sidebar's rail. */
	async open(): Promise<void> {
		await click(this.railIcon());
		await expectElementToBeVisible(this.panel(), "Diagnostics should show in the right sidebar");
	}

	/** Closes the right-sidebar panel if it is open so it does not crowd Settings. */
	async closeIfOpen(): Promise<void> {
		if (!(await this.closeButton().isVisible())) return;
		await click(this.closeButton());
		await expectElementToBeHidden(this.panel(), "The Diagnostics panel should close");
	}

	async verifyKernelShown(): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByTestId("diagnostics-kernel"),
			"Diagnostics should describe the kernel",
		);
	}

	async verifyPluginActive(pluginId: string): Promise<void> {
		await expectElementToContainText(
			getLocatorByTestId(`diagnostics-plugin-${pluginId}`),
			"active",
			{
				message: `${pluginId} should be listed as active`,
			},
		);
	}

	async openDaemons(): Promise<void> {
		await click(getLocatorByTestId("diagnostics-tab-daemons"));
		await expectElementToBeVisible(
			getLocatorByTestId("diagnostics-daemons"),
			"The Daemons tab should list the app's daemons",
		);
	}

	/** Requires the Daemons tab (`openDaemons`). `daemonKey` is `<plugin id>/<daemon id>`. */
	async verifyDaemonListed(daemonKey: string): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByTestId(`diagnostics-daemon-${daemonKey}`),
			`The Daemons tab should list ${daemonKey}`,
		);
	}

	async openFlags(): Promise<void> {
		await click(getLocatorByTestId("diagnostics-tab-flags"));
		await expectElementToBeVisible(
			getLocatorByTestId("diagnostics-flags"),
			"The Flags tab should list the declared flags",
		);
	}

	/** Requires the Flags tab (`openFlags`). `origin` is `default`, `source` or `override`. */
	async verifyFlagOrigin(flagId: string, origin: "default" | "source" | "override"): Promise<void> {
		await expectElementToContainText(
			getLocatorByTestId(`diagnostics-flag-row-${flagId}`).getByTestId("diagnostics-status"),
			origin,
			{ message: `Flag ${flagId} should take its value from its ${origin}` },
		);
	}

	async openIdentity(): Promise<void> {
		await click(getLocatorByTestId("diagnostics-tab-identity"));
		await expectElementToBeVisible(
			getLocatorByTestId("diagnostics-identity"),
			"The Identity tab should show kernel/identity",
		);
	}

	/** Requires the Identity tab (`openIdentity`): the primary account's source and email. */
	async verifyPrimaryIdentity(
		expected: { readonly source: string; readonly email: string },
		timeoutMs?: number,
	): Promise<void> {
		for (const text of [expected.source, expected.email]) {
			await expectElementToContainText(this.identityPrimary(), text, {
				message: `kernel/identity's primary account should show ${text}`,
				...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
			});
		}
	}
}
