import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatInvalidSendsData as data } from "../../testdata/chat/invalid-sends.js";

test.describe("Invalid and duplicate sends", () => {
	test.beforeEach(
		async ({ appShellPage, chatStubProviderPage, chatComposerPage, chatModelSelectorPage }) => {
			await appShellPage.verifyShellIsLoaded();
			await appShellPage.openSettings();
			await chatStubProviderPage.configureStubProvider();
			await appShellPage.leaveSettings();

			await chatComposerPage.openDraft();
			await chatModelSelectorPage.openModelSelector();
			await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
			await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
		},
	);

	test("whitespace-only input in an open chat keeps Send disabled and starts no turn @packaged", async ({
		chatComposerPage,
		chatStubProviderPage,
	}, testInfo) => {
		const selectedMarker = `${data.selectedTurn.marker}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
		const selectedTurn = {
			...data.selectedTurn,
			prompt: data.selectedTurn.prompt.replace(data.selectedTurn.marker, selectedMarker),
		};
		await chatComposerPage.send(selectedTurn.prompt);
		await chatComposerPage.verifyChatStarted(selectedTurn.prompt);
		await chatComposerPage.verifyAssistantReplyVisible(selectedTurn.reply);
		await chatComposerPage.verifyChatIdle();

		await chatComposerPage.typeMessage(data.whitespace);
		await chatComposerPage.verifySendDisabled();
		await chatComposerPage.verifyComposerKeepsDraft(data.whitespace);
		await chatComposerPage.pressKey("Enter");
		await chatComposerPage.verifySendDisabled();
		await chatComposerPage.verifyComposerKeepsDraft(data.whitespace);
		await chatComposerPage.verifyConversationOrder([selectedTurn]);

		await chatComposerPage.sendFollowUp(data.validDraft.prompt, data.validDraft.reply);
		await chatComposerPage.verifyConversationOrder([selectedTurn, data.validDraft]);
		await chatStubProviderPage.verifyMatchingRequestCount(selectedMarker, 1);
	});

	test("Enter pressed twice before the first turn completes sends one message and one request @packaged", async ({
		chatComposerPage,
		chatStubProviderPage,
	}, testInfo) => {
		const marker = `${data.duplicate.marker}-${testInfo.repeatEachIndex}-${testInfo.retry}`;
		const prompt = data.duplicate.prompt.replace(data.duplicate.marker, marker);

		await chatComposerPage.sendWithDoubleEnter(prompt);
		try {
			await chatComposerPage.verifyChatStarted(prompt);
			await chatStubProviderPage.waitForCapturedRequest(marker);
			await chatComposerPage.verifyChatWorking();
			await chatStubProviderPage.verifyMatchingRequestCount(marker, 1);
		} finally {
			await chatStubProviderPage.releaseGatedReply(marker);
		}
		await chatComposerPage.verifyAssistantReplyVisible(data.duplicate.reply);
		await chatComposerPage.verifyChatIdle();

		await chatComposerPage.verifyConversationOrder([{ prompt, reply: data.duplicate.reply }]);
		await chatComposerPage.verifySingleActiveChat();
		await chatComposerPage.verifySessionTitled(data.title);
		await chatComposerPage.verifySessionListedOnce(data.title);
		await chatComposerPage.verifyQueueEmpty();
		await chatStubProviderPage.verifyMatchingRequestCount(marker, 1);
	});
});
