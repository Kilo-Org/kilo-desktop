import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatMultiTurnData as data } from "../../testdata/chat/multi-turn.js";

test("a first prompt and two follow-ups stay in one open chat @packaged", async ({
	appShellPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettings();
	await chatStubProviderPage.configureStubProvider();
	await appShellPage.leaveSettings();

	await chatComposerPage.openDraft();
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
	await chatComposerPage.send(data.first.prompt);
	await chatComposerPage.verifyChatStarted(data.first.prompt);
	await chatComposerPage.verifyAssistantReplyVisible(data.first.reply);
	await chatComposerPage.verifySessionTitled(data.title);
	await chatComposerPage.sendFollowUp(data.second.prompt, data.second.reply);
	await chatComposerPage.sendFollowUp(data.third.prompt, data.third.reply);
	await chatComposerPage.verifyChatIdle();
	await chatComposerPage.verifyConversationOrder([data.first, data.second, data.third]);
	await chatComposerPage.verifyChatTab(data.title, true);
	await chatComposerPage.verifySessionTitled(data.title);
	await chatComposerPage.verifySessionListedOnce(data.title);

	await chatStubProviderPage.verifyCapturedTurn(data.second.marker, data.second.prompt, [
		data.first.prompt,
		data.first.reply,
	]);
	await chatStubProviderPage.verifyCapturedTurn(data.third.marker, data.third.prompt, [
		data.first.prompt,
		data.first.reply,
		data.second.prompt,
		data.second.reply,
	]);
});
