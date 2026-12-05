import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";

import type { ComposerDraftState } from "../composer/composer-draft";
import { isSessionRunning, type ChatThreadController } from "./chat-thread";
import { useSessionSlice } from "./store/hooks";

const ChatThreadContext = createContext<ChatThreadController | null>(null);

export function ChatThreadProvider({
	thread,
	children,
}: {
	thread: ChatThreadController;
	children: ReactNode;
}) {
	return <ChatThreadContext.Provider value={thread}>{children}</ChatThreadContext.Provider>;
}

/** The enclosing pane's thread: its composer, and how it sends. */
export function useChatThread(): ChatThreadController {
	const thread = useContext(ChatThreadContext);
	if (!thread) throw new Error("The composer needs its pane's chat thread.");
	return thread;
}

/** The chat the thread shows; null for a draft until its first send creates it. */
export function useThreadSessionId(thread: ChatThreadController): string | null {
	return useSyncExternalStore(thread.subscribe, thread.getSessionId, thread.getSessionId);
}

/** The thread's composer draft: its text and files. */
export function useComposerDraft(): ComposerDraftState {
	const { composer } = useChatThread();
	return useSyncExternalStore(composer.subscribe, composer.getSnapshot, composer.getSnapshot);
}

/** Whether the thread's chat runs a turn. */
export function useThreadRunning(): boolean {
	return useSessionSlice(useThreadSessionId(useChatThread()), isSessionRunning, false);
}
