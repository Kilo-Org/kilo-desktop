import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

/**
 * The reply and passage to mark: a message in the transcript and its quote.
 * `prefix` and `suffix` are short context around the passage (around 32
 * characters) and `startHint` a best-effort offset in the reply's rendered
 * text; kilo.chat finds the passage in the real rendered reply using them as
 * matching hints.
 */
export interface ReplyHighlightTarget {
	readonly messageId: string;
	readonly exact: string;
	readonly prefix?: string;
	readonly suffix?: string;
	readonly startHint?: number;
}

/**
 * The active highlight of one contribution: `current` returns the passage to
 * mark right now, or null when nothing should be marked; `subscribe` calls its
 * listener when that may have changed and returns an unsubscribe function.
 */
export interface ReplyHighlightSource {
	current(): ReplyHighlightTarget | null;
	subscribe(listener: () => void): () => void;
}

/** The transcript a highlight is for. */
export interface ReplyHighlightContext {
	readonly workSessionId: string;
	readonly chatId: string | null;
}

/**
 * Made once per transcript to give it a live highlight source, or null when
 * the contribution has nothing to mark there.
 */
export type ReplyHighlightImplementation = (
	context: ReplyHighlightContext,
) => ReplyHighlightSource | null;

/**
 * Highlights a passage in an agent reply, such as the sentence being read
 * aloud. A contribution supplies only the reply target and its text quote;
 * kilo.chat anchors it in the rendered reply, paints it over the reply's text
 * and keeps an actively highlighted reply mounted in the transcript window.
 * The implementation is made once per transcript from its
 * `{ workSessionId, chatId }`; `current()` returns the active quote or null,
 * and `subscribe` notifies when it may change.
 */
export const ReplyHighlight = defineExtensionPoint({
	id: "kilo.chat/reply-highlight",
	kind: "additive",
	description: "Highlights a passage in an agent reply, such as the sentence being read aloud.",
	implementation: implementation<ReplyHighlightImplementation>("renderer"),
});
