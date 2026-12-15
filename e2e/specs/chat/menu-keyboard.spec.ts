import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatMenuKeyboardData } from "../../testdata/chat/menu-keyboard.js";

/**
 * Keyboard handling of the welcome composer's `/` and `@` menus against the
 * packaged app. The menu parser, grouping and search are covered by component
 * tests; this proves which keys reach the open menu and that plain text never
 * becomes one.
 *
 * The single-row query keeps the Escape/Enter flow deterministic, the
 * multi-row query is what makes ArrowDown movement observable, and a leading
 * `/name` stays an open menu even when nothing matches, so the unknown-command
 * case has to be typed to see that (an empty) menu at all.
 */
test.describe("Chat welcome menu keyboard", () => {
	test("Escape closes the / menu and leaves the typed command unsent in the composer @smoke @packaged", async ({
		appShellPage,
		chatComposerPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();

		await chatComposerPage.typeSlashQuery(chatMenuKeyboardData.slashQuery);
		await chatComposerPage.verifyTriggerMenuOpen();
		await chatComposerPage.verifyHighlightedMenuItem(chatMenuKeyboardData.slashCommand);
		await chatComposerPage.pressKey("Escape");

		await chatComposerPage.verifyTriggerMenuClosed();
		await chatComposerPage.verifyComposerHoldsText(chatMenuKeyboardData.slashDraft);
		await chatComposerPage.verifyComposerHasNoChip();
	});

	test("ArrowDown moves the / menu highlight off the first row @packaged", async ({
		appShellPage,
		chatComposerPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();

		await chatComposerPage.typeSlashQuery(chatMenuKeyboardData.multiRowQuery);
		await chatComposerPage.verifyHighlightedMenuItem(chatMenuKeyboardData.slashCommand);
		await chatComposerPage.pressKey("ArrowDown");

		await chatComposerPage.verifyMenuItemNotHighlighted(chatMenuKeyboardData.slashCommand);
		await chatComposerPage.verifyOneMenuItemHighlighted();
	});

	test("Enter picks the highlighted command as a chip without sending @packaged", async ({
		appShellPage,
		chatComposerPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();

		await chatComposerPage.typeSlashQuery(chatMenuKeyboardData.slashQuery);
		await chatComposerPage.verifyHighlightedMenuItem(chatMenuKeyboardData.slashCommand);
		await chatComposerPage.pressKey("Enter");

		await chatComposerPage.verifyComposerCommand(chatMenuKeyboardData.slashCommand);
		// The args landing proves the composer still accepts keys: a send Enter
		// started would have left the starter inert.
		await chatComposerPage.typeMessageSequentially(chatMenuKeyboardData.commandArgumentTyped);
		await chatComposerPage.verifyComposerHoldsText(chatMenuKeyboardData.commandArgument);
		await chatComposerPage.verifyTriggerMenuClosed();
		await chatComposerPage.verifyStillOnDraft();
	});

	test("Escape closes the @ menu and leaves the typed mention text unsent @smoke @packaged", async ({
		appShellPage,
		chatComposerPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();

		await chatComposerPage.typeMessageSequentially(chatMenuKeyboardData.mentionText);
		await chatComposerPage.verifyTriggerMenuOpen();
		await chatComposerPage.pressKey("Escape");

		await chatComposerPage.verifyTriggerMenuClosed();
		await chatComposerPage.verifyComposerHoldsText(chatMenuKeyboardData.mentionText);
		await chatComposerPage.verifyComposerHasNoChip();
	});

	test("a mid-sentence / opens no menu", async ({ appShellPage, chatComposerPage }) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();

		await chatComposerPage.typeMessageSequentially(chatMenuKeyboardData.midSentenceText);

		await chatComposerPage.verifyTriggerMenuClosed();
	});

	test("an unknown /command opens an empty menu and sends as plain text once closed @packaged", async ({
		appShellPage,
		chatStubProviderPage,
		chatComposerPage,
		chatModelSelectorPage,
	}, testInfo) => {
		const marker = `${chatMenuKeyboardData.unknownMarkerPrefix}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
		const prompt = `${chatMenuKeyboardData.unknownCommand} ${marker}`;

		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await chatStubProviderPage.configureStubProvider();
		await appShellPage.leaveSettings();

		await chatComposerPage.openDraft();
		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);

		await chatComposerPage.typeMessageSequentially(chatMenuKeyboardData.unknownCommand);
		await chatComposerPage.verifyTriggerMenuOpen();
		await chatComposerPage.verifyTriggerMenuHasNoRows(
			chatMenuKeyboardData.unknownCommandEmptyLabel,
		);

		await chatComposerPage.typeMessageSequentially(` ${marker}`);
		await chatComposerPage.verifyTriggerMenuClosed();
		await chatComposerPage.pressKey("Enter");

		await chatComposerPage.verifyChatStarted(prompt);
		await chatStubProviderPage.verifyCapturedPromptContains(marker, prompt);
	});
});
