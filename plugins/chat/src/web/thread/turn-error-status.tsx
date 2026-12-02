import type { OpenCodeRuntimeExtras } from "@assistant-ui/react-opencode";
import type { FC } from "react";

import { useOpenCodeExtrasSlice } from "../runtime/use-optional-opencode-runtime-extras";
import { turnErrorText } from "./chat-error";
import { CHAT_ERROR_CARD, ChatErrorContent } from "./messages";

type ThreadState = OpenCodeRuntimeExtras["state"];

/** Whether a reply since the latest prompt already carries the error, shown on that reply. */
function replyShowsError({ messageOrder, messagesById }: ThreadState): boolean {
	for (let index = messageOrder.length - 1; index >= 0; index -= 1) {
		const info = messagesById[messageOrder[index]!]?.info;
		if (!info || info.role === "user") return false;
		if (info.error) return true;
	}
	return false;
}

const selectTurnError = ({ state }: OpenCodeRuntimeExtras) =>
	state.turnError && !replyShowsError(state) ? state.turnError : undefined;

/**
 * Under the transcript when the latest turn failed with no reply to show the
 * error on: Kilo refused the prompt, or reported a `session.error` before
 * the turn produced one (no model to run it with, say).
 */
export const TurnErrorStatus: FC = () => {
	const turnError = useOpenCodeExtrasSlice(selectTurnError);
	if (!turnError) return null;

	return (
		<div role="alert" className={CHAT_ERROR_CARD} data-qa-id="chat-message-error">
			<ChatErrorContent errorText={turnErrorText(turnError.error)} />
		</div>
	);
};
