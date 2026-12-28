import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatBusyQueueData as data } from "../../testdata/chat/busy-queue.js";

test("queues a follow-up while busy, pauses on Stop, and resumes it @packaged", async ({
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

	await chatComposerPage.send(data.held.prompt);
	await chatComposerPage.verifyChatStarted(data.held.prompt);
	await chatComposerPage.verifySingleActiveChat();
	await chatComposerPage.verifyChatBusy();

	await chatComposerPage.queueFollowUpWhileBusy(data.followUp.prompt);
	await chatComposerPage.verifyQueuedFollowUp(data.followUp.prompt);
	await chatStubProviderPage.verifyCapturedRequestAbsent(data.followUp.marker);

	await chatComposerPage.stopWorkingTurn();
	await chatComposerPage.verifyQueuedFollowUp(data.followUp.prompt);
	await chatComposerPage.verifyQueuePaused();
	await chatComposerPage.resumeQueue();
	await chatComposerPage.verifyAssistantReplyVisible(data.followUp.reply);
	await chatComposerPage.verifyChatIdle();
	await chatComposerPage.verifyUniqueTranscript(
		[data.held.prompt, data.followUp.prompt],
		data.followUp.reply,
	);
	await chatStubProviderPage.verifyCapturedTurn(data.followUp.marker, data.followUp.prompt, [
		data.held.prompt,
	]);
});
