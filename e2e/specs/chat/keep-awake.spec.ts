import { test } from "../../fixtures/chat/keep-awake.js";
import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { KEEP_AWAKE_HELD_PROMPT } from "../../testdata/chat/keep-awake.js";

test.afterEach(async ({ chatComposerPage, keepAwakePage }) => {
	try {
		await keepAwakePage.closeIfOpen();
		await chatComposerPage.stopGeneratingIfRunning();
	} finally {
		await keepAwakePage.reset();
	}
});

test("Keep Awake follows a held chat turn in packaged Desktop @smoke", async ({
	appShellPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
	keepAwakePage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await keepAwakePage.verifyNotInWorkSessionSidebar();
	await keepAwakePage.openFromSearch();
	await keepAwakePage.verifyState("off");
	await keepAwakePage.turnOn();
	await appShellPage.leaveSettings();

	await appShellPage.openSettings();
	await chatStubProviderPage.configureStubProvider();
	await appShellPage.leaveSettings();
	await chatComposerPage.openDraft();
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);

	await chatComposerPage.send(KEEP_AWAKE_HELD_PROMPT);
	await chatComposerPage.verifyChatStarted(KEEP_AWAKE_HELD_PROMPT);
	await keepAwakePage.open();
	await keepAwakePage.verifyState("active");

	await appShellPage.leaveSettings();
	await chatComposerPage.stopGenerating();
	await keepAwakePage.open();
	await keepAwakePage.verifyState("armed");
	await appShellPage.leaveSettings();
	await keepAwakePage.turnOffFromPalette();
	await keepAwakePage.open();
	await keepAwakePage.verifyState("off");
});
