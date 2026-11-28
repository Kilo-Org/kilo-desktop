import type { useAui } from "@assistant-ui/react";
import type { CreateAttachment } from "@assistant-ui/core";

import type { ComposerPrompt, ComposerPromptFile } from "../runtime/chat-actions";

/*
 * The assistant-ui composer's side of `ChatActions.restorePrompt` and
 * `clearComposerText`, until the composer leaves assistant-ui.
 */

type AuiClient = ReturnType<typeof useAui>;

/** A restored prompt file as the composer attaches it, matching how the transcript showed it. */
const attachmentFromPromptFile = (file: ComposerPromptFile): CreateAttachment =>
	file.mime.startsWith("image/")
		? {
				id: file.id,
				type: "image",
				name: file.name,
				contentType: file.mime,
				content: [{ type: "image", image: file.url }],
			}
		: {
				id: file.id,
				type: "file",
				name: file.name,
				contentType: file.mime,
				content: [{ type: "file", data: file.url, mimeType: file.mime }],
			};

export async function restorePromptToComposer(
	aui: AuiClient,
	prompt: ComposerPrompt,
): Promise<void> {
	const composer = aui.thread.composer();
	// Replace, not prepend: the reverted prompt becomes the new draft.
	composer.setText(prompt.text);

	const restoredIds = new Set(prompt.files.map(({ id }) => id));

	// `clearAttachments()` is safe here because the restored set is re-added below.
	const hasStale = composer.getState().attachments.some(({ id }) => id && !restoredIds.has(id));
	if (hasStale) {
		// A failed clear must not block the revert.
		await composer.clearAttachments().catch(() => undefined);
	}

	const currentIds = new Set(composer.getState().attachments.map(({ id }) => id));
	for (const file of prompt.files) {
		if (currentIds.has(file.id)) continue;
		// Serial on purpose: the composer appends attachments, so this keeps the original order.
		// A failed attachment must not block the revert.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		await composer.addAttachment(attachmentFromPromptFile(file)).catch(() => undefined);
	}
}

/** Empties the composer's text, keeping its attachments. */
export function clearComposerText(aui: AuiClient): void {
	aui.thread.composer().setText("");
}
