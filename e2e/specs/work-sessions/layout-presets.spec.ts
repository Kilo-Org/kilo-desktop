import { test } from "../../fixtures/chat.js";
import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { chatSendKeysData } from "../../testdata/chat/send-keys.js";

// A saved default shapes every later session, so it gets its own app.
test.use({ appIsolationKey: "layout-presets" });

test.describe("Session layout presets @smoke", () => {
	test.beforeEach(async ({ appShellPage, layoutPresetsPage }) => {
		await appShellPage.verifyShellIsLoaded();
		await layoutPresetsPage.clearDefault();
	});

	test("saves the current panes as the default layout and applies it to new sessions after a reload", async ({
		layoutPresetsPage,
	}) => {
		await layoutPresetsPage.openSessionWithAgentPane();
		await layoutPresetsPage.saveCurrentAsDefault("Layout persistence smoke");
		await layoutPresetsPage.reloadWindow();
		await layoutPresetsPage.verifyNewSessionUsesDefault("Layout persistence smoke");
	});

	test("lays out a session started with a message with the default layout, around its chat", async ({
		appShellPage,
		chatStubProviderPage,
		chatComposerPage,
		chatModelSelectorPage,
		layoutPresetsPage,
	}) => {
		await appShellPage.openSettings();
		await chatStubProviderPage.configureStubProvider();
		await appShellPage.leaveSettings();
		await layoutPresetsPage.openSessionWithAgentPane();
		await layoutPresetsPage.addSecondAgentPane();
		await layoutPresetsPage.saveCurrentAsDefault("Two agents smoke");

		await chatComposerPage.openDraft();
		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
		await chatComposerPage.send(chatSendKeysData.enterPrompt);

		await layoutPresetsPage.verifyStartedSessionHasBothAgentPanes();
	});
});
