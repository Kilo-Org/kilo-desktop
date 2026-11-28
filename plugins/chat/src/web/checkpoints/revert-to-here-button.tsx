import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Undo2Icon } from "lucide-react";
import type { FC } from "react";

import { useChatActions } from "../runtime/chat-actions";
import { useChatSessionId } from "../runtime/store/chat-session";
import { isChatSessionRunning } from "../runtime/store/chat-store";
import { useChatStore, useSessionSlice } from "../runtime/store/hooks";
import type { ChatSession } from "../runtime/store/types";
import { userMessageToComposerPrompt, useRevertRangeHasFileChanges } from "./checkpoint-revert";
import { useRevertPending } from "./revert-pending";
import { TooltipIconButton } from "../thread/tooltip-icon-button";

/** Whether the turn `messageId` starts has an answer: the next loaded message is an assistant step. */
const isAnswered = (session: ChatSession, messageId: string): boolean => {
	const position = session.messageIndex.get(messageId);
	return position !== undefined && session.messages[position + 1]?.type === "assistant";
};

export const RevertToHereButton: FC<{ messageId: string }> = ({ messageId }) => {
	const sessionId = useChatSessionId();
	const store = useChatStore();
	const actions = useChatActions();
	const answered = useSessionSlice(sessionId, (session) => isAnswered(session, messageId), false);
	const hasFileChanges = useRevertRangeHasFileChanges(messageId);
	const isRunning = useSessionSlice(sessionId, isChatSessionRunning, false);
	const { pendingId, setPendingId } = useRevertPending();

	if (!store || !sessionId || !answered || !hasFileChanges) return null;

	const reverting = pendingId === messageId;

	const revertNow = async () => {
		setPendingId(messageId);
		try {
			await store.revert(sessionId, messageId);
			const session = store.getSession(sessionId);
			if (session?.info?.revert?.messageID !== messageId) {
				// The boundary moved while our request was in flight (e.g. another
				// pane of the same session reverted elsewhere). Our clear-by-match in
				// RevertPendingProvider will never fire — clear manually.
				setPendingId(null);
			}
			const position = session?.messageIndex.get(messageId);
			const sent = position === undefined ? undefined : session?.messages[position];
			if (sent?.type === "user") await actions?.restorePrompt(userMessageToComposerPrompt(sent));
		} catch {
			// Clears on revert failure AND on post-revert composer-restore failure.
			// In the latter case the revert already landed; RevertPendingProvider
			// would clear pendingId on the next render anyway — clearing here just
			// removes the spinner slightly earlier, which is harmless.
			setPendingId(null);
			toast.error("Could not revert the conversation.");
		}
	};

	return (
		<TooltipIconButton
			tooltip={reverting ? "Reverting…" : isRunning ? "Wait for agent to finish" : "Revert to here"}
			aria-label="Revert to here"
			data-qa-id="kilo-revert-to-here-button"
			disabled={isRunning || pendingId !== null}
			onClick={() => {
				if (isRunning || pendingId !== null) return;
				void revertNow();
			}}
		>
			{reverting ? (
				<Spinner
					role="status"
					aria-label="Reverting"
					data-qa-id="kilo-revert-spinner"
					className="size-3.5"
				/>
			) : (
				<Undo2Icon className="size-3.5" />
			)}
		</TooltipIconButton>
	);
};
