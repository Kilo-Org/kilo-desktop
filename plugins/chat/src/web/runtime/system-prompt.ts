import type { QueryClient } from "@tanstack/react-query";

import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import {
	DESKTOP_CONTEXT_END,
	DESKTOP_CONTEXT_START,
	HTML_RENDER_SYSTEM_PROMPT,
	INSTRUCTIONS_HEADING,
	VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
} from "../../contracts";
import { cachedRulesReader, type RulesReadOptions } from "./rules-query";
import type { RulesReader } from "./workspace-rules";

export interface PromptFolder {
	readonly path: string;
	readonly isPrimary: boolean;
}

/** Origin's workspace context: the folders the chat may work in, the primary one first. */
export function workspaceSystemPrompt(folders: readonly PromptFolder[]): string | undefined {
	const primary = folders.find((folder) => folder.isPrimary);
	if (!primary) return undefined;
	const additional = folders.filter((folder) => !folder.isPrimary);
	return [
		"Workspace context for this session:",
		`- Primary folder (default working directory): ${JSON.stringify(primary.path)}`,
		...additional.map((folder) => `- Additional workspace folder: ${JSON.stringify(folder.path)}`),
		"All listed workspace folders are in scope and may be read from and written to.",
		"Use the primary folder as the default working directory, but consider every listed folder when locating or changing relevant files.",
	].join("\n");
}

/**
 * A session's workspace folders as its chat sees them: in a worktree the
 * worktree stands in for the primary folder.
 */
export function sessionFolders(
	folders: readonly PromptFolder[],
	directory: string | null,
): PromptFolder[] {
	return folders.map((folder) =>
		folder.isPrimary && directory ? { path: directory, isPrimary: true } : folder,
	);
}

/**
 * The workspace context, when to show visuals (`html_render`), checking before
 * claiming work or a missing tool, kilo.core's session-config instructions,
 * and the additional folders' instruction files, as one system prompt between
 * `DESKTOP_CONTEXT_START` and `DESKTOP_CONTEXT_END`: Kilo joins it into the
 * same system message as its own prompt, and the local model proxy ends
 * instruction blocks at those lines so neither side's other text is kept with
 * the other's blocks.
 */
export function chatSystemPrompt(
	folders: readonly PromptFolder[],
	instructions: readonly string[],
	folderInstructions: readonly string[],
): string {
	return [
		DESKTOP_CONTEXT_START,
		workspaceSystemPrompt(folders),
		HTML_RENDER_SYSTEM_PROMPT,
		VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
		...instructions,
		...folderInstructions,
		DESKTOP_CONTEXT_END,
	]
		.filter((part): part is string => Boolean(part?.trim()))
		.join("\n\n");
}

export const MAX_INSTRUCTION_FILE_CHARS = 16 * 1024;
export const MAX_FOLDER_INSTRUCTIONS_CHARS = 48 * 1024;

function instructionBlock(path: string, content: string): string {
	const body =
		content.length > MAX_INSTRUCTION_FILE_CHARS
			? `${content.slice(0, MAX_INSTRUCTION_FILE_CHARS)}\n[Truncated: ${path} is longer than 16 KB; read the file for the rest.]`
			: content;
	return `${INSTRUCTIONS_HEADING}${path}\n${body}`;
}

/**
 * The instruction files (AGENTS.md) of the workspace's additional folders,
 * one block each, as Kilo writes the primary folder's: Kilo loads only the
 * folder a chat runs in, so the others' instructions would otherwise be
 * missed. Each file is capped at 16 KB as soon as it is read (so an oversized
 * file is not held whole) and all of them at 48 KB; what didn't fit is named
 * in a closing note. A folder whose rules can't be read adds nothing.
 */
export async function additionalFolderInstructions(
	readRules: RulesReader,
	folders: readonly PromptFolder[],
): Promise<string[]> {
	const additional = folders.filter((folder) => !folder.isPrimary);
	const perFolder = await Promise.all(
		additional.map(async (folder) => {
			const rules = await readRules(folder.path).catch(() => undefined);
			return (rules?.files ?? [])
				.filter((file) => file.exists && file.content.trim())
				.map((file) => ({ path: file.path, block: instructionBlock(file.path, file.content) }));
		}),
	);
	const files = perFolder.flat();
	const blocks: string[] = [];
	const omitted: string[] = [];
	let total = 0;
	for (const file of files) {
		if (total + file.block.length > MAX_FOLDER_INSTRUCTIONS_CHARS) {
			omitted.push(file.path);
			continue;
		}
		blocks.push(file.block);
		total += file.block.length + 2;
	}
	if (omitted.length > 0) {
		blocks.push(
			`[Omitted instructions from: ${omitted.join(", ")} (over the 48 KB limit); read these files when relevant.]`,
		);
	}
	return blocks;
}

/**
 * `additionalFolderInstructions` over the window's Kilo connection and its
 * shared rules cache (`cachedRulesReader`); none while the server isn't
 * connected, and a cold folder that answers too slowly adds nothing rather
 * than holding the prompt.
 */
export async function folderInstructionsOver(
	queries: QueryClient,
	connect: () => Promise<ServerConnection>,
	folders: readonly PromptFolder[],
	options?: RulesReadOptions,
): Promise<string[]> {
	if (!folders.some((folder) => !folder.isPrimary)) return [];
	const connection = await connect().catch(() => undefined);
	if (!connection) return [];
	return additionalFolderInstructions(cachedRulesReader(queries, connection, options), folders);
}
