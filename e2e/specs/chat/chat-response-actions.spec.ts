import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatResponseActionsData as data } from "../../testdata/chat/response-actions.js";

test("response actions on a completed reply work and leave the turn intact @packaged", async ({
	appShellPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
	chatMessageActionsPage,
	readingPage,
	electronApp,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettings();
	await chatStubProviderPage.configureStubProvider();
	await appShellPage.leaveSettings();
	await chatComposerPage.openDraft();
	await chatMessageActionsPage.verifyNoResponseActions();
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
	await chatComposerPage.send(data.prompt);
	await chatComposerPage.verifyChatStarted(data.prompt);
	await chatComposerPage.verifyAssistantReplyVisible(data.reply);
	await chatMessageActionsPage.verifyResponseActions();

	await chatMessageActionsPage.copyReply(data.reply, electronApp);
	await chatMessageActionsPage.verifyTurnIntact(data.prompt, data.reply);

	await chatMessageActionsPage.toggleBookmark();
	await chatMessageActionsPage.expectBookmark(true);
	await chatMessageActionsPage.verifyTurnIntact(data.prompt, data.reply);
	await chatMessageActionsPage.toggleBookmark();
	await chatMessageActionsPage.expectBookmark(false);
	await chatMessageActionsPage.verifyTurnIntact(data.prompt, data.reply);
	await readingPage.openReplyFromActionBar(data.reply);
	await readingPage.exitFocusWithEscape();
	await chatMessageActionsPage.verifyTurnIntact(data.prompt, data.reply);
	await chatMessageActionsPage.openOverflowMenu();
	await chatMessageActionsPage.verifyOverflowMenu(data.moreMenuItem);
	await chatMessageActionsPage.dismissOverflowMenu();
	await chatMessageActionsPage.verifyTurnIntact(data.prompt, data.reply);
});
