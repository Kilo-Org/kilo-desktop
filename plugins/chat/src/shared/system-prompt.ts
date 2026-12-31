import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type { Chats, ChatSummary } from "@kilo-desktop/plugin-core/contracts";

import {
	DESKTOP_CONTEXT_END,
	DESKTOP_CONTEXT_START,
	HTML_RENDER_SYSTEM_PROMPT,
	VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
} from "../contracts";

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
 * claiming work or a missing tool, and kilo.core's session-config
 * instructions, as one system prompt between `DESKTOP_CONTEXT_START` and
 * `DESKTOP_CONTEXT_END`: Kilo joins it into the same system message as its
 * own prompt, and the local model proxy ends instruction blocks at those
 * lines so none of this text is kept with Kilo's last block.
 */
export function chatSystemPrompt(
	folders: readonly PromptFolder[],
	instructions: readonly string[],
): string {
	return [
		DESKTOP_CONTEXT_START,
		workspaceSystemPrompt(folders),
		HTML_RENDER_SYSTEM_PROMPT,
		VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
		...instructions,
		DESKTOP_CONTEXT_END,
	]
		.filter((part): part is string => Boolean(part?.trim()))
		.join("\n\n");
}

/** The system prompt for a chat just created, before any pane shows it. */
export async function createdChatSystemPrompt(
	chats: DomainObjectHandle<typeof Chats>,
	workSessionId: string,
	chat: ChatSummary,
): Promise<string> {
	const config = await chats.methods
		.chatConfig({
			chatId: chat.id,
			workSessionId,
			workspaceId: chat.workspaceId,
			directory: chat.directory,
		})
		.catch(() => undefined);
	return chatSystemPrompt(chat.workspaceFolders, config?.instructions ?? []);
}
