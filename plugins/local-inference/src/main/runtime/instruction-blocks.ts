/**
 * Kilo writes each loaded instruction file (AGENTS.md) into the system prompt
 * as `Instructions from: <path>\n<content>`, blocks joined by blank lines, and
 * no end marker; Kilo Desktop writes the additional workspace folders' files
 * the same way, inside its own context lines. The heading and those lines
 * live in kilo.chat's contracts so Desktop's writer and this reader agree.
 */
import {
	DESKTOP_CONTEXT_END,
	DESKTOP_CONTEXT_START,
	INSTRUCTIONS_HEADING,
} from "@kilo-desktop/plugin-chat/contracts";

/** The most instruction text a compact local prompt carries, whatever the model's context. */
export const MAX_LOCAL_INSTRUCTIONS_CHARS = 48 * 1024;
/**
 * A floor for when the model's context can't be known at all (no setting,
 * recipe, or readable GGUF metadata): llama-server never runs below it.
 */
const FALLBACK_CONTEXT_TOKENS = 4096;
/** The share of the model's context instructions may take, leaving room for the chat. */
const INSTRUCTIONS_CONTEXT_SHARE = 0.25;
/** A conservative characters-per-token estimate for English and code. */
const CHARS_PER_TOKEN = 3.5;

const BLOCK_ENDS = new Set([DESKTOP_CONTEXT_START, DESKTOP_CONTEXT_END]);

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

function blocksOf(text: string): string[] {
	const blocks: string[] = [];
	let current: string[] | undefined;
	const close = () => {
		const block = current?.join("\n").trim();
		if (block && block.length > INSTRUCTIONS_HEADING.length) blocks.push(block);
		current = undefined;
	};
	for (const line of text.split("\n")) {
		if (line.startsWith(INSTRUCTIONS_HEADING)) {
			close();
			current = [line];
		} else if (BLOCK_ENDS.has(line.trim())) {
			close();
		} else {
			current?.push(line);
		}
	}
	close();
	return blocks;
}

/**
 * The instruction-file blocks in a chat request's system messages. A block
 * runs from its heading to the next heading, one of Kilo Desktop's context
 * lines, or the end of its message. Kilo's own sections that follow its last
 * block before Desktop's context (skills, MCP instructions) still ride along
 * with it; the local prompt's budget bounds them.
 */
export function extractInstructionBlocks(messages: unknown): string[] {
	if (!Array.isArray(messages)) return [];
	return messages.filter(isSystemMessage).flatMap((message) => blocksOf(textOf(message.content)));
}

/**
 * How much instruction text a model with `contextTokens` of context can take:
 * a quarter of its context (the 4096-token floor when unknown), at most
 * `MAX_LOCAL_INSTRUCTIONS_CHARS`, so the chat itself still fits.
 */
export function localInstructionsBudget(contextTokens: number | undefined): number {
	const tokens = contextTokens && contextTokens > 0 ? contextTokens : FALLBACK_CONTEXT_TOKENS;
	return Math.min(
		MAX_LOCAL_INSTRUCTIONS_CHARS,
		Math.floor(tokens * INSTRUCTIONS_CONTEXT_SHARE * CHARS_PER_TOKEN),
	);
}

/**
 * The compact local system prompt followed by the instruction blocks, capped
 * at `budget` characters of instructions; a block that would pass the cap is
 * cut and the rest dropped, with a note saying so.
 */
export function localSystemContent(
	basePrompt: string,
	blocks: readonly string[],
	budget = MAX_LOCAL_INSTRUCTIONS_CHARS,
): string {
	const kept: string[] = [];
	let remaining = budget;
	for (const block of blocks) {
		if (block.length <= remaining) {
			kept.push(block);
			remaining -= block.length + 2;
			continue;
		}
		if (remaining > INSTRUCTIONS_HEADING.length) kept.push(block.slice(0, remaining));
		kept.push(
			`[Instructions truncated: workspace instructions are longer than this model's ${String(budget)}-character budget; read the files for the rest.]`,
		);
		break;
	}
	return [basePrompt, ...kept].join("\n\n");
}
