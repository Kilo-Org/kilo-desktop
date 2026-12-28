import {
	MODEL_SWITCH_ALPHA_DISPLAY_NAME,
	MODEL_SWITCH_ALPHA_MODEL_ID,
	MODEL_SWITCH_ALPHA_OPTION_ID,
	MODEL_SWITCH_BETA_DISPLAY_NAME,
	MODEL_SWITCH_BETA_MODEL_ID,
	MODEL_SWITCH_BETA_OPTION_ID,
	MODEL_SWITCH_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatModelSwitchData as data } from "../../testdata/chat/model-switch.js";

test.use({ appIsolationKey: "chat-model-switch" });

test("sends the selected model on each turn and keeps earlier turns unchanged @packaged", async ({
	appShellPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
}, testInfo) => {
	const firstMarker = `${data.first.marker}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
	const secondMarker = `${data.second.marker}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
	const firstPrompt = data.first.prompt.replace(data.first.marker, firstMarker);
	const secondPrompt = data.second.prompt.replace(data.second.marker, secondMarker);

	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettings();
	await chatStubProviderPage.configureModelSwitchStubProvider();
	await appShellPage.leaveSettings();

	await chatComposerPage.openDraft();
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(MODEL_SWITCH_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(MODEL_SWITCH_ALPHA_OPTION_ID);
	await chatModelSelectorPage.verifyTriggerLabel(MODEL_SWITCH_ALPHA_DISPLAY_NAME);
	await chatComposerPage.send(firstPrompt);
	await chatComposerPage.verifyChatStarted(firstPrompt);
	await chatComposerPage.verifyAssistantReplyVisible(data.first.reply);
	await chatComposerPage.verifySessionTitled(data.title);
	await chatComposerPage.verifyChatTab(data.title, true);
	await chatComposerPage.verifyConversationOrder([
		{ prompt: firstPrompt, reply: data.first.reply },
	]);
	await chatStubProviderPage.verifyCapturedRequestedModel(firstMarker, MODEL_SWITCH_ALPHA_MODEL_ID);
	await chatStubProviderPage.verifyMatchingRequestCount(firstMarker, 1);

	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(MODEL_SWITCH_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(MODEL_SWITCH_BETA_OPTION_ID);
	await chatModelSelectorPage.verifyTriggerLabel(MODEL_SWITCH_BETA_DISPLAY_NAME);
	await chatStubProviderPage.verifyMatchingRequestCount(firstMarker, 1);

	await chatComposerPage.sendFollowUp(secondPrompt, data.second.reply);
	await chatComposerPage.verifyChatIdle();
	await chatComposerPage.verifyConversationOrder([
		{ prompt: firstPrompt, reply: data.first.reply },
		{ prompt: secondPrompt, reply: data.second.reply },
	]);
	await chatComposerPage.verifySessionTitled(data.title);
	await chatComposerPage.verifySessionListedOnce(data.title);
	await chatComposerPage.verifySingleActiveChat();
	await chatStubProviderPage.verifyCapturedRequestedModel(secondMarker, MODEL_SWITCH_BETA_MODEL_ID);
	await chatStubProviderPage.verifyMatchingRequestCount(secondMarker, 1);
	await chatStubProviderPage.verifyCapturedTurn(secondMarker, secondPrompt, [
		firstPrompt,
		data.first.reply,
	]);
	await chatStubProviderPage.verifyCapturedRequestedModel(firstMarker, MODEL_SWITCH_ALPHA_MODEL_ID);
	await chatComposerPage.verifyRecordedTurnModels(data.title, [
		MODEL_SWITCH_ALPHA_MODEL_ID,
		MODEL_SWITCH_BETA_MODEL_ID,
	]);
});
