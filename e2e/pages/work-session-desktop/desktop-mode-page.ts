import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

import { NewWorkSessionPage } from "../work-sessions/new-work-session-page.js";

const AGENT_PANE_KIND = "kilo.chat/agent";

/**
 * Page object for `kilo.work-session-desktop`'s floating desktop arrangement
 * (behind `work-session-desktop`, enabled by `package:e2e`).
 */
export class DesktopModePage {
	readonly #newWorkSession = new NewWorkSessionPage();

	private readonly toggleButton = () => getLocatorByTestId("chat-pane-arrangement-desktop");
	private readonly surface = () => getLocatorByTestId("chat-pane-desktop-surface");

	async openSessionWithPane(): Promise<void> {
		await this.#newWorkSession.openAndStartEmptySession();
		await click(getLocatorByTestId("chat-pane-toolbar-add"));
		await click(getLocatorByTestId(`chat-pane-launch-${AGENT_PANE_KIND}`));
		await expectElementToBeVisible(
			this.toggleButton(),
			"Desktop mode button should appear in the session header when work-session-desktop is on",
		);
	}

	async enterDesktopMode(): Promise<void> {
		await click(this.toggleButton());
		await expectElementToBeVisible(
			this.surface(),
			"Clicking the Desktop toggle should switch the session to the floating desktop surface",
		);
	}

	async exitDesktopMode(): Promise<void> {
		await click(this.toggleButton());
		await expectElementToBeHidden(
			this.surface(),
			"Clicking the Desktop toggle again should return to tiled columns",
		);
	}
}
