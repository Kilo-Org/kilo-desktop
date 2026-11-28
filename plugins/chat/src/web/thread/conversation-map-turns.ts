import type { SessionMessageInfo } from "@kilocode/client";

import type { ConversationMapEntry } from "./conversation-map";

export const TITLE_LENGTH = 72;
export const PREVIEW_LENGTH = 240;

/** Cuts on a word boundary so a title never splits a word. */
export const cutAtWord = (text: string, limit: number) => {
	if (text.length <= limit) return text;
	const head = text.slice(0, limit);
	const boundary = head.lastIndexOf(" ");
	return boundary > limit / 2 ? head.slice(0, boundary) : head;
};

/** A message's text as lines, without markdown's leading markers. */
export const cleanLines = (text: string) =>
	text
		.trim()
		.split("\n")
		.map((line) => line.replace(/^[\s#>*`-]+/, "").trim())
		.filter(Boolean);

/**
 * A turn's map entry: what it asked names it; what it answered is the
 * useful preview, and a turn still being answered falls back to the rest of
 * its own text.
 */
export function describeTurnText(
	id: string,
	asked: readonly string[],
	answered: readonly string[] | undefined,
	label: string,
): ConversationMapEntry {
	const first = asked[0] ?? "";
	const title = cutAtWord(first, TITLE_LENGTH);
	const preview = (
		answered ? answered.join(" ") : [first.slice(title.length), ...asked.slice(1)].join(" ")
	)
		.trim()
		.slice(0, PREVIEW_LENGTH);
	return { id, title: title || label, ...(preview ? { preview } : {}) };
}

type User = Extract<SessionMessageInfo, { type: "user" }>;
type Assistant = Extract<SessionMessageInfo, { type: "assistant" }>;

const assistantText = (message: Assistant) =>
	message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

const userLabel = (message: User) => {
	const files = message.files ?? [];
	if (files.some((file) => file.mime.startsWith("image/"))) return "Image";
	if (files.length > 0) return "File";
	return "Message";
};

const assistantLabel = (message: Assistant) => {
	const tools = message.content.flatMap((part) => (part.type === "tool" ? [part.name] : []));
	if (tools.length === 1) return tools[0]!;
	if (tools.length > 1) return `${tools.length} tool calls`;
	if (message.content.some((part) => part.type === "reasoning")) return "Reasoning";
	return "Response";
};

interface StoredTurn {
	readonly head: User | Assistant;
	readonly answers: Assistant[];
}

const describedStoredTurns = new WeakMap<
	SessionMessageInfo,
	{ answers: readonly Assistant[]; entry: ConversationMapEntry }
>();

const describeStoredTurn = ({ head, answers }: StoredTurn): ConversationMapEntry => {
	const cached = describedStoredTurns.get(head);
	if (
		cached &&
		cached.answers.length === answers.length &&
		cached.answers.every((answer, index) => answer === answers[index])
	) {
		return cached.entry;
	}
	const asked = cleanLines(head.type === "user" ? head.text : assistantText(head));
	const answer = answers.find((candidate) => assistantText(candidate).trim());
	const entry = describeTurnText(
		head.id,
		asked,
		answer ? cleanLines(assistantText(answer)) : undefined,
		head.type === "user" ? userLabel(head) : assistantLabel(head),
	);
	describedStoredTurns.set(head, { answers: [...answers], entry });
	return entry;
};

/**
 * The map entries of messages the transcript doesn't show yet, straight from
 * the stored v2 messages (assistant-ui never sees them): one per prompt, as
 * the shown turns are described. Steps that answer no prompt (the history's
 * first) make a turn of their own, as they do in the transcript.
 */
export function storedTurnEntries(messages: readonly SessionMessageInfo[]): ConversationMapEntry[] {
	const turns: StoredTurn[] = [];
	for (const message of messages) {
		if (message.type === "user") {
			turns.push({ head: message, answers: [] });
		} else if (message.type === "assistant") {
			const current = turns.at(-1);
			if (current) current.answers.push(message);
			else turns.push({ head: message, answers: [] });
		}
	}
	return turns.map(describeStoredTurn);
}
