import type { PromptMessagePart } from "./store/types";

/** A prompt's parts as v2's one text and its files by URL (data URLs for inline content). */
export const toPromptInput = (parts: readonly PromptMessagePart[]) => {
	const texts: string[] = [];
	const files: { uri: string; name?: string }[] = [];
	for (const part of parts) {
		if (part.type === "text") texts.push(part.text);
		else files.push({ uri: part.url, ...(part.filename != null && { name: part.filename }) });
	}
	return { text: texts.join("\n\n"), files };
};
