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
}, testInfo) => {
	const marker = `${data.followUp.marker}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
	const followUpPrompt = data.followUp.prompt.replace(data.followUp.marker, marker);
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

	await chatComposerPage.queueFollowUpWhileBusy(followUpPrompt);
	await chatComposerPage.verifyQueuedFollowUp(followUpPrompt);
	await chatStubProviderPage.verifyMatchingRequestCount(marker, 0);
	// Pause and resume first: it proves the item reached main's queue before Stop, and it
	// leaves the queue unpaused so the "Stop pauses it" check below is meaningful.
	await chatComposerPage.pauseQueuedFollowUp();
	await chatComposerPage.resumeQueue(false);
	await chatComposerPage.verifyQueuedFollowUp(followUpPrompt);

	await chatComposerPage.stopWorkingTurn();
	await chatComposerPage.verifyQueuedFollowUp(followUpPrompt);
	await chatComposerPage.resumeQueue(true);
	await chatComposerPage.verifyAssistantReplyVisible(data.followUp.reply);
	await chatComposerPage.verifyChatIdle();
	await chatComposerPage.verifyUniqueTranscript(
		[data.held.prompt, followUpPrompt],
		data.followUp.reply,
	);
	await chatStubProviderPage.verifyMatchingRequestCount(marker, 1);
	await chatStubProviderPage.verifyCapturedTurn(marker, followUpPrompt, [data.held.prompt]);
});
