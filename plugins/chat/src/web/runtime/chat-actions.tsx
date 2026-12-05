import { createContext, useContext, type ReactNode } from "react";

/** A file a prompt carried, as the composer takes it back. */
export interface ComposerPromptFile {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
	/** A data URL (inline files) or the file's URI. */
	readonly url: string;
}

/** A prompt to put back in the composer (a reverted turn's). */
export interface ComposerPrompt {
	readonly text: string;
	readonly files: readonly ComposerPromptFile[];
}

/**
 * What the transcript asks of the pane that shows it beyond the window's
 * `ChatStore`: sending as the person (with the pane's agent, model and
 * system prompt) and the pane's composer. The agent pane provides it over its
 * composer; a plan pane sends with the implementing agent and has no
 * composer; a subagent pane provides none.
 */
export interface ChatActions {
	/** Sends `text` as a prompt, as the person. */
	sendText(text: string): Promise<void>;
	/** Sends what the composer holds, as its Send button does; false without a composer. */
	sendComposer(): boolean;
	/** Puts a prompt in the composer, replacing what it holds. */
	restorePrompt(prompt: ComposerPrompt): Promise<void>;
	/** Empties the composer's text, keeping its attachments. */
	clearComposerText(): void;
}

const ChatActionsContext = createContext<ChatActions | null>(null);

export function ChatActionsProvider({
	actions,
	children,
}: {
	actions: ChatActions | null;
	children: ReactNode;
}) {
	return <ChatActionsContext.Provider value={actions}>{children}</ChatActionsContext.Provider>;
}

/** The enclosing pane's actions; null where the transcript is read-only. */
export const useChatActions = (): ChatActions | null => useContext(ChatActionsContext);
