import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/chat.js";
import {
	chatAttachmentData,
	chatAttachmentMatrixMarkers,
} from "../../testdata/chat/attachments.js";

/**
 * The negative/edge attachment matrix `chat-attachments.spec.ts` deferred:
 * dropzone intake, two attachments per send, removal before send, and an
 * unsupported type. The accept list (`openCodeAttachmentAdapter.ts`) covers
 * images, PDFs, text and common code extensions; anything else is dropped
 * silently because both intake paths swallow the adapter's rejection.
 */
test.describe("Chat attachment matrix", () => {
	test("drops an image onto the welcome composer @smoke @packaged", async ({
		appShellPage,
		chatComposerPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();

		await chatComposerPage.dropAttachment(chatAttachmentData.image);

		await chatComposerPage.verifyAttachmentCount(1);
		await chatComposerPage.verifyAttachmentVisible();
	});

	test("sends two attachments in one message @packaged", async ({
		appShellPage,
		chatComposerPage,
		chatModelSelectorPage,
		chatStubProviderPage,
	}, testInfo) => {
		const marker = `${chatAttachmentMatrixMarkers.multiSend}-${testInfo.repeatEachIndex}-${testInfo.retry}`;

		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await chatStubProviderPage.configureStubProvider();
		await appShellPage.leaveSettings();

		await chatComposerPage.openDraft();
		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);

		await chatComposerPage.addAttachment(chatAttachmentData.image.path);
		await chatComposerPage.addAttachment(chatAttachmentData.photo.path);
		await chatComposerPage.verifyAttachmentCount(2);

		await chatComposerPage.send(marker);

		await chatComposerPage.verifyChatStarted(marker);
		await chatStubProviderPage.verifyCapturedImageByteLengths(marker, [
			chatAttachmentData.image.expectedByteLength,
			chatAttachmentData.photo.expectedByteLength,
		]);
	});

	test("sends only the remaining attachment after removing one @packaged", async ({
		appShellPage,
		chatComposerPage,
		chatModelSelectorPage,
		chatStubProviderPage,
	}, testInfo) => {
		const marker = `${chatAttachmentMatrixMarkers.removeThenSend}-${testInfo.repeatEachIndex}-${testInfo.retry}`;

		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await chatStubProviderPage.configureStubProvider();
		await appShellPage.leaveSettings();

		await chatComposerPage.openDraft();
		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);

		await chatComposerPage.addAttachment(chatAttachmentData.image.path);
		await chatComposerPage.addAttachment(chatAttachmentData.photo.path);
		await chatComposerPage.removeAttachmentWithThumbnailWidth(chatAttachmentData.image.pixelWidth);
		await chatComposerPage.verifyAttachmentCount(1);

		await chatComposerPage.send(marker);

		await chatComposerPage.verifyChatStarted(marker);
		await chatStubProviderPage.verifyCapturedImageByteLengths(marker, [
			chatAttachmentData.photo.expectedByteLength,
		]);
	});

	test("adds nothing for an unsupported file dropped onto the composer @packaged", async ({
		appShellPage,
		chatComposerPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();

		await chatComposerPage.dropAttachment(chatAttachmentData.unsupported);
		await chatComposerPage.dropAttachment(chatAttachmentData.image);

		await chatComposerPage.verifyAttachmentCount(1);
	});
});
