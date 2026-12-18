import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import { chatModeSelectorData } from "../../testdata/chat/mode-selector.js";

const { modeLabels, defaultMode, selectedMode } = chatModeSelectorData;

test("composer controls render, stay in view, and restore their values @packaged", async ({
	appShellPage,
	chatComposerPage,
	chatModeSelectorPage,
	chatModelSelectorPage,
	chatApprovalSelectorPage,
	chatStubProviderPage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettings();
	await chatStubProviderPage.configureStubProvider();
	await appShellPage.leaveSettings();
	await chatComposerPage.openDraft();

	await chatComposerPage.verifyAttachControl();
	await chatComposerPage.verifySendAccessibleName();
	await chatComposerPage.verifySendDisabled();
	await chatComposerPage.typeMessage("Composer controls draft");
	await chatComposerPage.verifySendEnabled();
	await chatComposerPage.verifyComposerControlsInBounds();
	await chatComposerPage.clearComposer();
	await chatComposerPage.verifySendDisabled();

	await chatModeSelectorPage.verifyTriggerLabel(modeLabels[defaultMode]);
	await chatModeSelectorPage.openModeSelector();
	await chatModeSelectorPage.verifyMenuOpen();
	await chatModeSelectorPage.verifyBuiltInModesInOrder();
	await chatModeSelectorPage.verifyModeIsSelected(defaultMode);
	await chatModeSelectorPage.closeWithEscape();
	await chatModeSelectorPage.verifyMenuClosed();
	await chatModeSelectorPage.selectMode(selectedMode);
	await chatModeSelectorPage.verifyTriggerLabel(modeLabels[selectedMode]);
	await chatModeSelectorPage.openModeSelector();
	await chatModeSelectorPage.verifyModeIsSelected(selectedMode);
	await chatModeSelectorPage.selectMode(defaultMode);
	await chatModeSelectorPage.verifyTriggerLabel(modeLabels[defaultMode]);

	await chatModelSelectorPage.openModelSelector();
	const originalModel = await chatModelSelectorPage.readCurrentModelOptionId();
	await chatModelSelectorPage.verifyMenuOpen();
	await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
	await chatModelSelectorPage.verifyTriggerContains("e2e-stub-model");
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.verifySelectedOption(CUSTOM_MODEL_OPTION_ID);
	await chatModelSelectorPage.closeWithEscape();
	await chatModelSelectorPage.verifyMenuClosed();

	const originalApproval = await chatApprovalSelectorPage.readApprovalLabel();
	const originalApprovalMode = originalApproval === "Auto" ? "auto" : "manual";
	const otherApprovalMode = originalApprovalMode === "auto" ? "manual" : "auto";
	const selectApproval = async (mode: "auto" | "manual") =>
		mode === "auto"
			? chatApprovalSelectorPage.selectAutoApproval()
			: chatApprovalSelectorPage.selectManualApproval();
	await chatApprovalSelectorPage.openApprovalSelector();
	await chatApprovalSelectorPage.verifyApprovalModeIsSelected(originalApprovalMode);
	await chatApprovalSelectorPage.closeWithEscape();
	await chatApprovalSelectorPage.verifyApprovalMenuClosed();
	await chatApprovalSelectorPage.openApprovalSelector();
	await selectApproval(otherApprovalMode);
	await chatApprovalSelectorPage.verifyApprovalLabel(
		otherApprovalMode === "auto" ? "Auto" : "Manual",
	);
	await chatApprovalSelectorPage.openApprovalSelector();
	await selectApproval(originalApprovalMode);
	await chatApprovalSelectorPage.verifyApprovalLabel(originalApproval);

	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.restoreModel(originalModel);
});
