import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatActiveLayoutData } from "../../testdata/chat/active-chat-layout.js";

/**
 * The active chat's layout after a first send: the starter is replaced by one
 * Agent pane, the transcript carries both messages, the sidebar tab is the
 * selected one, and the composer dock plus footer close the pane bottom.
 */
test.describe("Active chat layout", () => {
	test("the starter becomes the selected chat with transcript, docked composer and footer after the first send @packaged", async ({
		appShellPage,
		newChatPage,
		chatStubProviderPage,
		chatComposerPage,
		chatModelSelectorPage,
		sessionListPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await newChatPage.openNewSessionPage();
		await newChatPage.verifyStarterOnly();

		await appShellPage.openSettings();
		await chatStubProviderPage.configureStubProvider();
		await appShellPage.leaveSettings();

		await chatComposerPage.openDraft();
		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
		await chatComposerPage.send(chatActiveLayoutData.prompt);

		await chatComposerPage.verifyChatStarted(chatActiveLayoutData.prompt);
		await chatComposerPage.verifyAssistantReplyVisible(chatActiveLayoutData.reply);
		await sessionListPage.verifyActiveTab(chatActiveLayoutData.title);
		await chatComposerPage.verifySingleActiveChat();
		await chatComposerPage.verifyActiveChatLayout();
	});
});
