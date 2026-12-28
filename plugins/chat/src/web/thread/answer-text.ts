export interface MessagePart {
	readonly type: string;
	readonly text?: string;
}

/**
 * The reply's final answer: its text after the last tool call. Kilo merges
 * every step of a turn into one reply, and the text a step says before its
 * tool call ("Let me check the file") is part of the work the transcript
 * folds away, not the answer. Only tool calls mark work: every step also ends
 * in a data part (`opencode-step-finish`), which comes after the answer.
 * Reasoning is never the answer.
 */
export function finalAnswerText(parts: readonly MessagePart[]): string {
	const lastWork = parts.findLastIndex((part) => part.type === "tool-call");
	return parts
		.slice(lastWork + 1)
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join("\n\n");
}
