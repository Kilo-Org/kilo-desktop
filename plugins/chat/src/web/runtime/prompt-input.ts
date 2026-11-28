import {
	resolveFileMediaType,
	resolveImageMediaType,
	toMediaWireUrl,
} from "@assistant-ui/core/internal";

import type { PromptMessagePart } from "./store/types";

/** A prompt's parts as v2's one text and its files by URL (data URLs for inline content). */
export const toPromptInput = (parts: readonly PromptMessagePart[]) => {
	const texts: string[] = [];
	const files: { uri: string; name?: string }[] = [];
	for (const part of parts) {
		if (part.type === "text") texts.push(part.text);
		else if (part.type === "image") {
			const mime = resolveImageMediaType(
				part.image,
				(part as { contentType?: string }).contentType,
			);
			files.push({
				uri: toMediaWireUrl(part.image, mime),
				...(part.filename != null && { name: part.filename }),
			});
		} else if (part.type === "file") {
			const mime = resolveFileMediaType(part.data, part.mimeType);
			files.push({
				// An `id` reference is an opaque handle; sent unwrapped so it fails loudly.
				uri: part.sourceType === "id" ? part.data : toMediaWireUrl(part.data, mime),
				...(part.filename != null && { name: part.filename }),
			});
		}
	}
	return { text: texts.join("\n\n"), files };
};
