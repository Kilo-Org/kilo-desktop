/**
 * Kilo writes each loaded instruction file (AGENTS.md) into the system prompt
 * as `Instructions from: <path>\n<content>`, blocks joined by blank lines;
 * Kilo Desktop writes the additional workspace folders' files the same way.
 */
const INSTRUCTIONS_HEADING = "Instructions from: ";
const HEADING_AT_LINE_START = /^Instructions from: /gm;

export const MAX_LOCAL_INSTRUCTIONS_CHARS = 48 * 1024;

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part: unknown) =>
			part && typeof part === "object" && "text" in part && typeof part.text === "string"
				? part.text
				: "",
		)
		.join("\n\n");
}

function isSystemMessage(message: unknown): message is { role: "system"; content?: unknown } {
	return (
		!!message &&
		typeof message === "object" &&
		"role" in message &&
		(message as { role?: unknown }).role === "system"
	);
}

/**
 * The instruction-file blocks in a chat request's system messages. A block
 * runs from its heading to the next heading or the end of its message, as
 * Kilo writes no end marker; anything after the last block in a message goes
 * with it, which the local prompt's cap bounds.
 */
export function extractInstructionBlocks(messages: unknown): string[] {
	if (!Array.isArray(messages)) return [];
	return messages.filter(isSystemMessage).flatMap((message) => {
		const text = textOf(message.content);
		const starts = [...text.matchAll(HEADING_AT_LINE_START)].map((match) => match.index);
		return starts
			.map((start, index) => text.slice(start, starts[index + 1]).trim())
			.filter((block) => block.length > INSTRUCTIONS_HEADING.length);
	});
}

/**
 * The compact local system prompt followed by the instruction blocks, capped
 * at 48 KB of instructions; a block that would pass the cap is cut and the
 * rest dropped, with a note saying so.
 */
export function localSystemContent(basePrompt: string, blocks: readonly string[]): string {
	const kept: string[] = [];
	let remaining = MAX_LOCAL_INSTRUCTIONS_CHARS;
	for (const block of blocks) {
		if (block.length <= remaining) {
			kept.push(block);
			remaining -= block.length + 2;
			continue;
		}
		if (remaining > INSTRUCTIONS_HEADING.length) kept.push(block.slice(0, remaining));
		kept.push("[Instructions truncated: workspace instructions are longer than 48 KB.]");
		break;
	}
	return [basePrompt, ...kept].join("\n\n");
}
