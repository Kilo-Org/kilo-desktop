import type { SessionMessageInfo, SessionMessageUser } from "@kilocode/client";

/** The user message that starts the turn `messageId` belongs to. */
export function previousUserMessage(
	messages: readonly SessionMessageInfo[],
	messageId: string,
): SessionMessageUser | undefined {
	const index = messages.findIndex((message) => message.id === messageId);
	for (let at = index; at >= 0; at--) {
		const message = messages[at]!;
		if (message.type === "user") return message;
	}
	return undefined;
}

export function userPromptText(message: SessionMessageUser): string | undefined {
	return message.text.trim() || undefined;
}

/**
 * Retry a failed turn. `failedMessageId` is one of the failed turn's
 * messages (its errored assistant step). With a `retry` callback
 * (server-backed session) the turn is sent again through its user message id.
 * Without one (local runtime / tests) the user prompt is appended as a fresh
 * turn. The tail guard keeps the retry target unambiguous: only the last turn
 * of the transcript can be retried.
 */
export async function retryFailedPrompt(input: {
	messages: readonly SessionMessageInfo[];
	failedMessageId: string;
	retry?: (userMessageId: string) => Promise<void>;
	append: (text: string) => void;
}): Promise<boolean> {
	const { messages, failedMessageId } = input;
	const user = previousUserMessage(messages, failedMessageId);
	if (!user) return false;
	const failedIndex = messages.findIndex((message) => message.id === failedMessageId);
	if (messages.slice(failedIndex + 1).some((message) => message.type === "user")) return false;
	if (input.retry) {
		await input.retry(user.id);
		return true;
	}
	const text = userPromptText(user);
	if (!text) return false;
	input.append(text);
	return true;
}
