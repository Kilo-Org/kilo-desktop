import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

/**
 * Page object for Config Explorer in the shell's right sidebar (`kilo.config-explorer`).
 */
export class ConfigExplorerPage {
	private readonly railIcon = () =>
		getLocatorByTestId("right-sidebar-panel-kilo.config-explorer/config-explorer");
	private readonly panel = () => getLocatorByTestId("config-explorer-panel");
	private readonly closeButton = () => getLocatorByTestId("right-sidebar-close");
	private readonly settingsSection = () => getLocatorByTestId("settings-section-config-explorer");
	private readonly visibleToggle = () => getLocatorByTestId("config-explorer-visible-toggle");
	private readonly allLayersChip = () => getLocatorByTestId("config-explorer-layer-all");
	private readonly builtinLayer = () => getLocatorByTestId("config-explorer-layer-builtin");
	private readonly configDirLayer = () => getLocatorByTestId("config-explorer-layer-config-dir");
	private readonly inlineLayer = () => getLocatorByTestId("config-explorer-layer-inline-content");
	private readonly runtimeLayer = () =>
		getLocatorByTestId("config-explorer-layer-runtime-approved");
	private readonly traceToggle = () => getLocatorByTestId("config-explorer-trace-toggle");
	private readonly traceWinnerAction = () =>
		getLocatorByTestId("config-explorer-trace-winner-action");
	private readonly traceWinnerLayer = () =>
		getLocatorByTestId("config-explorer-trace-winner-layer");
	private readonly configTab = () => getLocatorByTestId("config-explorer-tab-config");
	private readonly configTabPanel = () => getLocatorByTestId("config-explorer-config-tab");
	private readonly rawTab = () => getLocatorByTestId("config-explorer-tab-raw");
	private readonly rawInlineJson = () =>
		getLocatorByTestId("config-explorer-raw-json-inline-content");

	async verifyIconHidden(): Promise<void> {
		await expectElementToBeHidden(
			this.railIcon(),
			"Config Explorer icon should stay hidden from the right sidebar by default",
		);
	}

	async setEnabledInSettings(enabled: boolean): Promise<void> {
		await click(this.settingsSection());
		await expectElementToBeVisible(
			this.visibleToggle(),
			"Settings → Developer → Config Explorer should offer the visibility switch",
		);
		const target = String(enabled);
		const current = await this.visibleToggle().getAttribute("aria-checked");
		if (current !== target) await click(this.visibleToggle());
		await expectElementToHaveAttribute(this.visibleToggle(), "aria-checked", target, {
			message: `The Config Explorer toggle should be ${enabled ? "on" : "off"}`,
		});
	}

	async open(): Promise<void> {
		await click(this.railIcon());
		await expectElementToBeVisible(
			this.panel(),
			"Config Explorer panel should open in the right sidebar",
		);
	}

	async closeIfOpen(): Promise<void> {
		if (!(await this.closeButton().isVisible())) return;
		await click(this.closeButton());
		await expectElementToBeHidden(this.panel(), "Config Explorer panel should close");
	}

	async verifyPrecedenceChipsAndDefaultTrace(): Promise<void> {
		await expectElementToBeVisible(this.allLayersChip(), "All layers chip should be visible");
		await expectElementToBeVisible(
			this.builtinLayer(),
			"Layer 1 Built-in defaults chip should be visible",
		);
		await expectElementToBeVisible(
			this.configDirLayer(),
			"Layer 4 KILO_CONFIG_DIR chip should be visible",
		);
		await expectElementToBeVisible(
			this.inlineLayer(),
			"Layer 5 KILO_CONFIG_CONTENT chip should be visible",
		);
		await expectElementToBeVisible(
			this.runtimeLayer(),
			"Layer 8 Runtime approved chip should be visible",
		);
		await click(this.traceToggle());
		await expectElementToContainText(
			this.traceWinnerAction(),
			"ask",
			"Default bash tar trace should resolve to ask",
		);
		await expectElementToContainText(
			this.traceWinnerLayer(),
			"KILO_CONFIG_CONTENT",
			"Default bash tar trace should be won by KILO_CONFIG_CONTENT",
		);
	}

	async openConfigAndRawTabs(): Promise<void> {
		await click(this.configTab());
		await expectElementToBeVisible(
			this.configTabPanel(),
			"Merged Config tab should render when selected",
		);

		await click(this.rawTab());
		await click(this.inlineLayer());
		await expectElementToBeVisible(
			this.rawInlineJson(),
			"Redacted JSON for KILO_CONFIG_CONTENT should be visible",
		);
	}
}
