import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatFollowUpFailureData as data } from "../../testdata/chat/follow-up-failure.js";

test("a failed follow-up keeps the chat intact and a recovery follow-up continues it @packaged", async ({
	appShellPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
}, testInfo) => {
	const run = `${testInfo.repeatEachIndex}-${testInfo.retry}`;
	const failingMarker = `${data.failing.marker}-RUN-${run}`;
	const failingPrompt = data.failing.prompt.replace(data.failing.marker, failingMarker);
	const recoveryMarker = `${data.recovery.marker}-RUN-${run}`;
	const recoveryPrompt = data.recovery.prompt.replace(data.recovery.marker, recoveryMarker);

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

	await chatComposerPage.sendFailingFollowUp(failingPrompt, data.failing.errorMessage);
	await chatComposerPage.verifyTranscriptOrder([
		{ role: "user", text: data.first.prompt },
		{ role: "assistant", text: data.first.reply },
		{ role: "user", text: failingPrompt },
		{ role: "assistant", text: data.failing.errorMessage },
	]);
	await chatComposerPage.verifyChatTab(data.title, true);
	await chatComposerPage.verifySessionTitled(data.title);
	await chatComposerPage.verifySingleActiveChat();
	await chatComposerPage.verifyChatIdle();

	await chatComposerPage.sendFollowUp(recoveryPrompt, data.recovery.reply);
	await chatComposerPage.verifyTranscriptOrder([
		{ role: "user", text: data.first.prompt },
		{ role: "assistant", text: data.first.reply },
		{ role: "user", text: failingPrompt },
		{ role: "user", text: recoveryPrompt },
		{ role: "assistant", text: data.recovery.reply },
	]);
	await chatComposerPage.verifyChatTab(data.title, true);
	await chatComposerPage.verifySessionTitled(data.title);
	await chatComposerPage.verifySessionListedOnce(data.title);

	await chatStubProviderPage.verifyCapturedErrorResponse(
		failingMarker,
		400,
		data.failing.errorMessage,
	);
	await chatStubProviderPage.verifyCapturedTurn(recoveryMarker, recoveryPrompt, [
		data.first.prompt,
		data.first.reply,
	]);
	await chatStubProviderPage.verifyMatchingRequestCount(recoveryMarker, 1);
});
