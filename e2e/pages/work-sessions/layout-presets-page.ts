import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveCount,
	fill,
	getLocatorByRole,
	getLocatorByTestId,
	pressPageKeyboard,
	reloadPage,
} from "@anaconda/playwright-utils";

import { callDomainObject } from "../../utils/kernel-bridge.js";
import { NewWorkSessionPage, WORK_SESSIONS_CALLER } from "./new-work-session-page.js";

/** The Agent pane kind kilo.chat contributes. */
export const AGENT_PANE_KIND = "kilo.chat/agent";

/**
 * The open session's Layouts menu (kilo.work-sessions, behind `chat-layouts`,
 * which `package:e2e` turns on). Presets live in kilo.work-sessions'
 * main-side store, so a saved default survives a window reload and shapes
 * every new session, unless it is started with a tool.
 */
export class LayoutPresetsPage {
	readonly #newWorkSession = new NewWorkSessionPage();

	private readonly menu = () => getLocatorByTestId("chat-layouts-menu");
	private readonly agentPane = () => getLocatorByTestId("kilo-agent-pane");
	private readonly applyItem = (name: string) =>
		getLocatorByRole("menuitem", { name: `Apply ${name}`, exact: true });

	/** Test setup: specs share an app, so an earlier one's default would shape this one's sessions. */
	async clearDefault(): Promise<void> {
		await callDomainObject({
			domainId: "kilo.work-sessions/layout-presets",
			method: "setDefault",
			input: { id: null },
			caller: WORK_SESSIONS_CALLER,
		});
	}

	/** A new empty session with an Agent pane: a layout with one reusable pane to save. */
	async openSessionWithAgentPane(): Promise<void> {
		await this.#newWorkSession.openAndStartEmptySession();
		await click(getLocatorByTestId("chat-pane-toolbar-add"));
		await click(getLocatorByTestId(`chat-pane-launch-${AGENT_PANE_KIND}`));
		await expectElementToBeVisible(
			this.agentPane(),
			"Adding an Agent pane from the session header's + menu should show it",
		);
		await expectElementToBeVisible(this.menu(), "An open session should offer its Layouts menu");
	}

	async saveCurrentAsDefault(name: string): Promise<void> {
		await click(this.menu());
		await click(getLocatorByTestId("chat-layout-save-current"));
		await fill(getLocatorByTestId("chat-layout-name"), name);
		await click(getLocatorByTestId("chat-layout-default"));
		await click(getLocatorByTestId("chat-layout-save"));
		await expectElementToBeHidden(getLocatorByTestId("chat-layout-name"), {
			message: "Saving the layout should close the save dialog",
		});
	}

	async reloadWindow(): Promise<void> {
		await reloadPage();
	}

	/** Adds a second Agent pane beside the first, so the layout differs from a lone chat's. */
	async addSecondAgentPane(): Promise<void> {
		await click(getLocatorByTestId("chat-pane-toolbar-add"));
		await click(getLocatorByTestId(`chat-pane-launch-${AGENT_PANE_KIND}`));
		await this.verifyAgentPaneCount(2, "Adding an Agent pane should show it beside the first");
	}

	/**
	 * A session started with a message is laid out with the default layout
	 * around its chat: the chat takes one Agent slot, and the layout adds the
	 * other.
	 */
	async verifyStartedSessionHasBothAgentPanes(): Promise<void> {
		await this.verifyAgentPaneCount(
			2,
			"A session started with a message should open with the default layout's two Agent panes",
		);
	}

	private async verifyAgentPaneCount(count: number, message: string): Promise<void> {
		await expectElementToHaveCount(
			getLocatorByTestId("kilo-agent-pane", { onlyVisible: true }),
			count,
			{ message },
		);
	}

	/** An empty session starts from the default layout: it opens with the saved Agent pane. */
	async verifyNewSessionUsesDefault(name: string): Promise<void> {
		await this.#newWorkSession.openAndStartEmptySession();
		await expectElementToBeVisible(
			this.agentPane(),
			"A new empty session should open with the default layout's Agent pane",
		);
		await click(this.menu());
		await expectElementToContainText(this.applyItem(name), "Default", {
			message: `The Layouts menu should mark "${name}" as the default after a reload`,
		});
		await pressPageKeyboard("Escape");
	}
}
