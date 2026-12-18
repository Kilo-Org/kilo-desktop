import { expect, type ElectronApplication, type Locator } from "@playwright/test";
import {
	click,
	expectElementToBeEnabled,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToHaveAttribute,
	expectElementToHaveCount,
	expectElementToHaveText,
	focus,
	getLocatorByRole,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";
import { getPage } from "@anaconda/playwright-utils/page-utils";
import { boxOf } from "../../utils/boxes.js";

export class ChatMessageActionsPage {
	private readonly assistantMessages = () => getPage().locator('[data-role="assistant"]');
	private readonly userMessages = () => getPage().locator('[data-role="user"]');
	private readonly assistantCopy = () =>
		this.assistantMessages().getByRole("button", { name: "Copy", exact: true });
	private readonly moreButton = () =>
		this.assistantMessages().getByRole("button", { name: "More", exact: true });
	private readonly bookmark = () => getLocatorByTestId("chat-message-bookmark");
	private readonly readReply = () => getLocatorByTestId("chat-message-read");
	private readonly composer = () => getLocatorByRole("textbox", { name: "Message input" });
	private readonly menu = () => getPage().getByRole("menu");
	private readonly menuItems = () => getPage().getByRole("menuitem");
	private async expectAction(name: string, locator: Locator): Promise<void> {
		await expectElementToBeVisible(locator, { message: `"${name}" should be visible` });
		await expectElementToBeEnabled(locator, { message: `"${name}" should be enabled` });
		const tabIndex = await locator.evaluate((element) => (element as HTMLElement).tabIndex);
		expect(tabIndex, `"${name}" should be in the Tab order`).toBeGreaterThanOrEqual(0);
		await focus(locator);
		await expect(locator, `"${name}" should take keyboard focus`).toBeFocused();
	}
	async verifyNoResponseActions(): Promise<void> {
		await expectElementToHaveCount(this.assistantMessages(), 0, {
			message: "No response actions render before the first reply",
		});
		const user = this.userMessages();
		await expectElementToHaveCount(user.getByTestId("chat-message-bookmark"), 0, {
			message: "The user message should not offer the bookmark action",
		});
		await expectElementToHaveCount(user.getByTestId("chat-message-read"), 0, {
			message: "The user message should not offer the read action",
		});
	}
	async verifyResponseActions(): Promise<void> {
		await this.expectAction("Copy", this.assistantCopy());
		await this.expectAction("Bookmark chat", this.bookmark());
		await this.expectAction("Read", this.readReply());
		await this.expectAction("More", this.moreButton());
	}
	async copyReply(reply: string, electronApp: ElectronApplication): Promise<void> {
		await click(this.assistantCopy());
		const clipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
		expect(clipboard, "Copy should put the reply on the clipboard").toBe(reply);
	}
	async toggleBookmark(): Promise<void> {
		await click(this.bookmark());
	}
	async expectBookmark(pressed: boolean): Promise<void> {
		const state = String(pressed);
		await expectElementToHaveAttribute(this.bookmark(), "aria-pressed", state, {
			message: `Bookmark aria-pressed should be ${state}`,
		});
	}
	async openOverflowMenu(): Promise<void> {
		await click(this.moreButton());
		await expectElementToBeVisible(this.menu(), { message: "More menu should open" });
	}
	async verifyOverflowMenu(itemLabel: string): Promise<void> {
		await expectElementToHaveCount(this.menuItems(), 1, {
			message: "The More menu should contain exactly one item",
		});
		await expectElementToBeEnabled(getPage().getByRole("menuitem", { name: itemLabel }), {
			message: `"${itemLabel}" should be enabled`,
		});
	}
	async dismissOverflowMenu(): Promise<void> {
		await getPage().keyboard.press("Escape");
		await expectElementToBeHidden(this.menu(), {
			message: "Escape should dismiss the More menu",
		});
	}
	async verifyTurnIntact(prompt: string, reply: string): Promise<void> {
		const user = this.userMessages().filter({ hasText: prompt });
		const replyLocator = this.assistantMessages().filter({ hasText: reply });
		await expectElementToHaveCount(user, 1, { message: "The user message should appear once" });
		await expectElementToHaveCount(replyLocator, 1, { message: "The reply should appear once" });
		const userBox = await boxOf(user, "The user message");
		const replyBox = await boxOf(replyLocator, "The assistant reply");
		expect(userBox.y, "The reply should render below the prompt").toBeLessThan(replyBox.y);
		await expectElementToHaveText(this.composer(), "", {
			message: "The composer should stay cleared",
		});
	}
}
