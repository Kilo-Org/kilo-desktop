import { MessageNotSentError } from "@assistant-ui/react";
import type { OpenCodeRuntimeBackend } from "@kilo-desktop/react-opencode";

import type { ChatServices } from "./chat-services";
import { createPromptSender, type PromptOptions } from "./prompt-options";
import { createChatStoreThreads, type ChatStoreThreads } from "./store/compat-threads";
import type { PromptMessagePart } from "./store/types";

export interface CreatedChat {
	readonly id: string;
	readonly directory: string | null;
	/** The work session the chat was created in, when the creator knows it. */
	readonly workSessionId?: string;
}

export interface ChatBackendOptions extends PromptOptions {
	readonly services: ChatServices;
	/** Creates the draft's chat on its first send. */
	readonly createChat: () => Promise<CreatedChat>;
	readonly onCreateFailed?: (error: unknown) => void;
	/**
	 * A draft's first message failed to send while nothing showed it (its
	 * pane closed while the chat was created): what it had, for the chat's
	 * work session to keep as its draft.
	 */
	readonly onOrphanedFirstMessage?: (
		chat: CreatedChat,
		parts: readonly PromptMessagePart[],
	) => void;
}

/** A message as a draft, which carries text alone: its text, and the files it can no longer carry. */
export function draftText(parts: readonly PromptMessagePart[]): string {
	const text = parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n")
		.trim();
	const files = parts
		.flatMap((part) => (part.type !== "text" && "filename" in part ? [part.filename] : []))
		.filter((name): name is string => !!name);
	if (files.length === 0) return text;
	const note = `(Re-attach these files: ${files.join(", ")})`;
	return text ? `${text}\n\n${note}` : note;
}

/**
 * The react-opencode backend for one pane's thread, over the window's
 * `ChatStore` (see store/compat-threads.ts). Work sessions own the chat list,
 * so the thread list is always empty: the runtime opens the pane's chat by
 * id, or starts a draft whose first send creates the chat through
 * kilo.work-sessions (with this app's stamp, permission rules and work
 * session). The draft's first message is held by the store and sent from
 * there once the chat exists, so a pane closed meanwhile doesn't lose it
 * (see `ChatStore.createDraft`).
 * Prompts carry the options read at send time (`createPromptSender`).
 */
export type ChatBackend = OpenCodeRuntimeBackend & { readonly threads: ChatStoreThreads };

export function createChatBackend(options: ChatBackendOptions): ChatBackend {
	const { services } = options;
	services.connectEvents();
	let created: CreatedChat | undefined;
	const threads = createChatStoreThreads(services.store, {
		sender: createPromptSender(services.client, options),
		onOrphanedFailure: (_sessionId, parts) => {
			if (created) options.onOrphanedFirstMessage?.(created, parts);
		},
	});
	return {
		client: services.transcriptClient,
		listSessionPage: async () => ({ sessions: [] }),
		initializeSession: async () => {
			let chat: CreatedChat;
			threads.draft.creating();
			try {
				chat = await options.createChat();
			} catch (error) {
				threads.draft.failed(error);
				options.onCreateFailed?.(error);
				// Nothing reached the server: the composer takes the draft back.
				throw new MessageNotSentError(error instanceof Error ? error.message : undefined);
			}
			created = chat;
			threads.draft.created(chat.id);
			return { id: chat.id, ...(chat.directory ? { directory: chat.directory } : {}) };
		},
		threads,
	};
}
