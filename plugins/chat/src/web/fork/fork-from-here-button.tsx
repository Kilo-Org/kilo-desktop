import { SplitIcon } from "lucide-react";
import type { FC } from "react";

import { useChatSessionId } from "../runtime/store/chat-session";
import { isChatSessionRunning } from "../runtime/store/chat-store";
import { useChatStore, useSessionSlice } from "../runtime/store/hooks";
import { TooltipIconButton } from "../thread/tooltip-icon-button";
import { useFork } from "./fork-context";

/**
 * Forks the chat at this user message into a new chat (the agent pane's
 * `ForkContext`). Hidden on the first message (nothing to fork) and on
 * messages the server hasn't confirmed yet — a pending send lives only in
 * the session's outbox, never in its `messageIndex`. Subscribes to a boolean
 * only, so streamed tokens never re-render earlier messages; whether the chat
 * is mid-turn is read on click.
 *
 * Never fork through `ChatStore.fork()`: it calls the server directly,
 * skipping kilo.core, which re-applies the chat's permission rules and keeps
 * the fork out of sight until they are.
 */
export const ForkFromHereButton: FC<{ messageId: string; first: boolean }> = ({
	messageId,
	first,
}) => {
	const fork = useFork();
	const store = useChatStore();
	const chatId = useChatSessionId();
	const confirmed = useSessionSlice(
		chatId,
		(session) => session.messageIndex.has(messageId),
		false,
	);
	if (!fork || !store || !chatId || first || !confirmed) return null;

	const forkHere = () => {
		const session = store.getSession(chatId);
		fork.fork({
			chatId,
			messageId,
			midTurn: session ? isChatSessionRunning(session) : false,
		});
	};

	return (
		<TooltipIconButton
			tooltip="Fork to new chat"
			aria-label="Fork to new chat"
			data-qa-id="kilo-fork-from-here-button"
			disabled={fork.pending}
			onClick={forkHere}
		>
			<SplitIcon className="size-3.5" />
		</TooltipIconButton>
	);
};
