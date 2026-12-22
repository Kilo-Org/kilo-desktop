import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { expect, test } from "../../fixtures/chat.js";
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
	}) => {
		await chatComposerPage.send(data.selectedTurn.prompt);
		await chatComposerPage.verifyChatStarted(data.selectedTurn.prompt);
		await chatComposerPage.verifyAssistantReplyVisible(data.selectedTurn.reply);
		await chatComposerPage.verifyChatIdle();

		await chatComposerPage.typeMessage(data.whitespace);
		await chatComposerPage.verifySendDisabled();
		await chatComposerPage.verifyComposerKeepsDraft();
		await chatComposerPage.pressKey("Enter");
		await chatComposerPage.verifySendDisabled();
		await chatComposerPage.verifyConversationOrder([data.selectedTurn]);

		await chatComposerPage.typeMessage(data.validDraft);
		await chatComposerPage.verifySendEnabled();
		await chatComposerPage.verifyComposerHoldsText(data.validDraft);
	});

	test("Enter pressed twice before the first turn completes sends one message and one request @packaged", async ({
		chatComposerPage,
		chatStubProviderPage,
	}) => {
		await chatComposerPage.sendWithDoubleEnter(data.duplicate.prompt);
		await chatComposerPage.verifyChatStarted(data.duplicate.prompt);
		await chatComposerPage.verifyAssistantReplyVisible(data.duplicate.reply);
		await chatComposerPage.verifyChatIdle();

		await chatComposerPage.verifyConversationOrder([data.duplicate]);
		await chatComposerPage.verifySingleActiveChat();
		await chatComposerPage.verifySessionTitled(data.title);
		await chatComposerPage.verifySessionListedOnce(data.title);
		await chatComposerPage.verifyQueueEmpty();
		expect(
			await chatStubProviderPage.readMatchingRequestCount(data.duplicate.marker),
			"A second Enter on the cleared composer should not reach the model again",
		).toBe(1);
	});
});
