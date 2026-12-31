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
import { chatModelSwitchBusyData as data } from "../../testdata/chat/model-switch-busy.js";

test.use({ appIsolationKey: "chat-model-switch-busy" });

test("switching models while a turn is busy applies to the next turn @packaged", async ({
	appShellPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
}, testInfo) => {
	const gatedMarker = `${data.gated.marker}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
	const followUpMarker = `${data.followUp.marker}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
	const gatedPrompt = data.gated.prompt.replace(data.gated.marker, gatedMarker);
	const followUpPrompt = data.followUp.prompt.replace(data.followUp.marker, followUpMarker);
	const gatedTurn = { prompt: gatedPrompt, reply: data.gated.reply };
	const followUpTurn = { prompt: followUpPrompt, reply: data.followUp.reply };

	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettings();
	await chatStubProviderPage.configureModelSwitchStubProvider();
	await appShellPage.leaveSettings();

	await chatComposerPage.openDraft();
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(MODEL_SWITCH_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(MODEL_SWITCH_ALPHA_OPTION_ID);
	await chatModelSelectorPage.verifyTriggerLabel(MODEL_SWITCH_ALPHA_DISPLAY_NAME);
	await chatComposerPage.send(gatedPrompt);
	try {
		await chatComposerPage.verifyChatStarted(gatedPrompt);
		await chatComposerPage.verifyChatBusy();
		await chatStubProviderPage.verifyCapturedRequestedModel(
			gatedMarker,
			MODEL_SWITCH_ALPHA_MODEL_ID,
		);

		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(MODEL_SWITCH_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(MODEL_SWITCH_BETA_OPTION_ID);
		await chatModelSelectorPage.verifyTriggerLabel(MODEL_SWITCH_BETA_DISPLAY_NAME);
		await chatComposerPage.verifyChatBusy();
		await chatStubProviderPage.verifyMatchingRequestCount(gatedMarker, 1);
	} catch (error) {
		// Cleanup after a failed assertion must not hide the original failure.
		await chatStubProviderPage.releaseGatedReply(gatedMarker).catch(() => undefined);
		throw error;
	}
	await chatStubProviderPage.releaseGatedReply(gatedMarker);
	await chatComposerPage.verifyAssistantReplyVisible(data.gated.reply);
	await chatComposerPage.verifyChatIdle();
	await chatComposerPage.verifySessionTitled(data.title);
	await chatModelSelectorPage.verifyTriggerLabel(MODEL_SWITCH_BETA_DISPLAY_NAME);
	await chatComposerPage.verifyRecordedTurnModels(data.title, [MODEL_SWITCH_ALPHA_OPTION_ID]);

	await chatComposerPage.sendFollowUp(followUpPrompt, data.followUp.reply);
	await chatComposerPage.verifyChatIdle();
	await chatComposerPage.verifyConversationOrder([gatedTurn, followUpTurn]);
	await chatStubProviderPage.verifyCapturedRequestedModel(
		followUpMarker,
		MODEL_SWITCH_BETA_MODEL_ID,
	);
	await chatStubProviderPage.verifyCapturedTurn(followUpMarker, followUpPrompt, [
		gatedPrompt,
		data.gated.reply,
	]);
	await chatStubProviderPage.verifyMatchingRequestCount(gatedMarker, 1);
	await chatStubProviderPage.verifyMatchingRequestCount(followUpMarker, 1);
	await chatComposerPage.verifyRecordedTurnModels(data.title, [
		MODEL_SWITCH_ALPHA_OPTION_ID,
		MODEL_SWITCH_BETA_OPTION_ID,
	]);
	await chatComposerPage.verifySessionListedOnce(data.title);
	await chatComposerPage.verifySingleActiveChat();
});
