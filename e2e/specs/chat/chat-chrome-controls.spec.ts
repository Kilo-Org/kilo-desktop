import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatChromeControlsData as data } from "../../testdata/chat/chrome-controls.js";

test("an active chat's top bar, tab strip and right rail controls are named, focusable and safe @packaged", async ({
	appShellPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
	domainMapPage,
	electronApp,
}) => {
	await appShellPage.verifyShellIsLoaded();
	try {
		await appShellPage.openSettings();
		await chatStubProviderPage.configureStubProvider();
		await domainMapPage.setEnabledInSettings(true);
		await appShellPage.leaveSettings();
		await chatComposerPage.openDraft();
		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
		await chatComposerPage.send(data.prompt);
		await chatComposerPage.verifyChatStarted(data.prompt);
		await chatComposerPage.verifyAssistantReplyVisible(data.reply);
		await chatComposerPage.verifySessionTitled(data.title);
		const topBarControls = ["Toggle navigation", "Agents", "Add tab group", "Carousel"];
		await appShellPage.verifyChromeControls(topBarControls);
		await chatComposerPage.verifyChatTab(data.title, true);
		await chatComposerPage.verifyChatTabControls(data.title);
		await chatComposerPage.addAgentTab(data.agentKindId);
		await chatComposerPage.verifyChatTab(data.secondTabTitle, true);
		await chatComposerPage.verifyChatTab(data.title, false);
		await chatComposerPage.closeChatTab(data.secondTabTitle);
		await chatComposerPage.verifyChatTab(data.title, true);
		await chatComposerPage.verifyAssistantReplyVisible(data.reply);
		await appShellPage.verifyChromeControls([data.domainMapTitle]);
		await appShellPage.toggleRightRailFromKeyboard(data.domainMapTitle, true);
		await appShellPage.verifyChromeControls([
			`Expand ${data.domainMapTitle}`,
			`Close ${data.domainMapTitle}`,
		]);
		await appShellPage.toggleRightRailFromKeyboard(data.domainMapTitle, false);
		await appShellPage.verifyWindowControlsEnabled(electronApp);
	} finally {
		await domainMapPage.closeIfOpen();
		await appShellPage.openSettingsIfClosed();
		await domainMapPage.setEnabledInSettings(false);
		await appShellPage.leaveSettings();
	}
});
