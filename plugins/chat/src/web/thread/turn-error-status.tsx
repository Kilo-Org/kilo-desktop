import { useAuiState } from "@assistant-ui/react";
import type { OpenCodeRuntimeExtras } from "@assistant-ui/react-opencode";
import type { FC } from "react";

import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";

import { useOpenCodeExtrasSlice } from "../runtime/use-optional-opencode-runtime-extras";
import { turnErrorText } from "./chat-error";
import { CHAT_ERROR_CARD, ChatErrorContent } from "./messages";

const selectHistoryLoaded = (extras: OpenCodeRuntimeExtras) =>
	extras.state.loadState.type === "ready";

/**
 * Under the transcript when the latest turn failed with nothing to show the
 * error on, so a turn Kilo refused or reported failed ends visibly instead of
 * working forever.
 *
 * A turn the server ran or refused is recorded by the main process as the
 * chat's `lastError`, which the session list already shows and which survives
 * a reload; that card needs the transcript to have a prompt to sit under, or
 * no messages at all (a first prompt the server never recorded). A send that
 * never reached the server has no such record, and the runtime keeps its own
 * error until the next turn starts.
 */
export const TurnErrorStatus: FC = () => {
	const chatId = useAuiState((s) => s.threadListItem.remoteId);
	const lastError = useDomainObjectState(Chats, (state) =>
		chatId ? state.chats[chatId]?.activity.lastError : undefined,
	);
	const sendError = useOpenCodeExtrasSlice((extras) => extras.state.turnError);
	// An empty transcript only means "no prompt recorded" once its history has loaded.
	const historyLoaded = useOpenCodeExtrasSlice(selectHistoryLoaded) ?? false;
	const unanswered = useAuiState(
		(s) =>
			!s.thread.isRunning &&
			(s.thread.messages.length === 0 ? historyLoaded : s.thread.messages.at(-1)?.role === "user"),
	);
	const error = sendError?.error ?? (unanswered ? lastError : undefined);
	if (!error) return null;

	return (
		<div role="alert" className={CHAT_ERROR_CARD} data-qa-id="chat-message-error">
			<ChatErrorContent errorText={turnErrorText(error)} />
		</div>
	);
};
