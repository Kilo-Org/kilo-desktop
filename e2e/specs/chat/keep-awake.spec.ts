import { test } from "../../fixtures/chat/keep-awake.js";
import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { KEEP_AWAKE_HELD_PROMPT } from "../../testdata/chat/keep-awake.js";

test.afterEach(async ({ chatComposerPage, keepAwakePage }) => {
	try {
		await chatComposerPage.stopGeneratingIfRunning();
	} finally {
		await keepAwakePage.turnOffFromPaletteIfEnabled();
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
	await keepAwakePage.verifyState("off");
	await appShellPage.openSettings();
	await chatStubProviderPage.configureStubProvider();
	await appShellPage.leaveSettings();
	await chatComposerPage.openDraft();
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);

	await keepAwakePage.turnOn();
	await chatComposerPage.send(KEEP_AWAKE_HELD_PROMPT);
	await chatComposerPage.verifyChatStarted(KEEP_AWAKE_HELD_PROMPT);
	await keepAwakePage.verifyState("active");

	await chatComposerPage.stopGenerating();
	await keepAwakePage.verifyState("armed");
	await keepAwakePage.turnOffFromPalette();
	await keepAwakePage.verifyState("off");
});
