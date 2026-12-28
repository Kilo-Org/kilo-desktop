import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

import { NewWorkSessionPage } from "../work-sessions/new-work-session-page.js";

const AGENT_PANE_KIND = "kilo.chat/agent";
const DESKTOP_ARRANGEMENT_ID = "kilo.work-session-desktop/desktop";

/**
 * Page object for `kilo.work-session-desktop`'s floating desktop arrangement
 * (behind `work-session-desktop`, enabled by `package:e2e`).
 */
export class DesktopModePage {
	readonly #newWorkSession = new NewWorkSessionPage();

	private readonly layoutMenu = () => getLocatorByTestId("chat-layouts-menu");
	private readonly desktopOption = () =>
		getLocatorByTestId(`chat-pane-arrangement-${DESKTOP_ARRANGEMENT_ID}`);
	private readonly tilesOption = () => getLocatorByTestId("chat-pane-arrangement-tiles");
	private readonly surface = () => getLocatorByTestId("chat-pane-desktop-surface");

	async openSessionWithPane(): Promise<void> {
		await this.#newWorkSession.openAndStartEmptySession();
		await click(getLocatorByTestId("chat-pane-toolbar-add"));
		await click(getLocatorByTestId(`chat-pane-launch-${AGENT_PANE_KIND}`));
		await expectElementToBeVisible(
			this.layoutMenu(),
			"Layout menu should appear in the session header once a pane is open",
		);
	}

	async enterDesktopMode(): Promise<void> {
		await click(this.layoutMenu());
		await expectElementToBeVisible(
			this.desktopOption(),
			"Desktop arrangement option should appear in the Layout menu when work-session-desktop is on",
		);
		await click(this.desktopOption());
		await expectElementToBeVisible(
			this.surface(),
			"Selecting Desktop in the Layout menu should switch the session to the floating desktop surface",
		);
	}

	async exitDesktopMode(): Promise<void> {
		await click(this.layoutMenu());
		await click(this.tilesOption());
		await expectElementToBeHidden(
			this.surface(),
			"Selecting Tiles in the Layout menu should return to tiled columns",
		);
	}
}
