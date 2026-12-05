// Folds a Kilo v2 session's events into its messages, as kilo2's own client
// does (`packages/client/src/solid/data.ts` on kilocode `v2`), so a transcript
// built from the stream matches the one `message.list` serves.
//
// Events fold into a `TranscriptDraft`: the session's messages copied once
// per batch however many events it holds, with the id → position index kept
// beside them. Messages are never mutated: every change replaces the message
// it touches, so a message's identity changes exactly when it does (the
// projection's cache key). Streaming events address the latest part of a kind
// in one assistant message (text and reasoning by recency, tools by call id);
// an event for a message that isn't loaded is dropped, as kilo2's client
// drops it.
import type {
	SessionMessageAssistant,
	SessionMessageAssistantReasoning,
	SessionMessageAssistantText,
	SessionMessageAssistantTool,
	SessionMessageInfo,
} from "@kilocode/client";

import type { KiloEventFrame } from "./events";

export type Transcript = readonly SessionMessageInfo[];

type Assistant = SessionMessageAssistant;
type Content = Assistant["content"][number];

/** Each message's position by id. */
export const indexMessages = (messages: Transcript): Map<string, number> =>
	new Map(messages.map((message, position) => [message.id, position]));

/**
 * A session's messages being changed by a batch of events: copied on the
 * first change, with the position index kept in step.
 */
export class TranscriptDraft {
	readonly #base: Transcript;
	#baseIndex: ReadonlyMap<string, number> | undefined;
	#messages: SessionMessageInfo[] | undefined;
	#index: Map<string, number> | undefined;

	constructor(messages: Transcript, index?: ReadonlyMap<string, number>) {
		this.#base = messages;
		this.#baseIndex = index;
	}

	get messages(): Transcript {
		return this.#messages ?? this.#base;
	}

	get changed(): boolean {
		return this.#messages !== undefined;
	}

	/** The messages and their index (the ones given back when nothing changed). */
	result(): { readonly messages: Transcript; readonly index: ReadonlyMap<string, number> } {
		return { messages: this.messages, index: this.#readIndex() };
	}

	indexOf(id: string): number {
		return this.#readIndex().get(id) ?? -1;
	}

	at(position: number): SessionMessageInfo | undefined {
		return this.messages[position];
	}

	replace(position: number, message: SessionMessageInfo): void {
		const messages = this.#write();
		const previous = messages[position];
		messages[position] = message;
		if (previous && previous.id !== message.id) {
			const index = this.#writeIndex();
			index.delete(previous.id);
			index.set(message.id, position);
		}
	}

	/** Appends `message` unless one with its id is held. */
	append(message: SessionMessageInfo): boolean {
		if (this.indexOf(message.id) >= 0) return false;
		const messages = this.#write();
		this.#writeIndex().set(message.id, messages.length);
		messages.push(message);
		return true;
	}

	remove(position: number): void {
		const messages = this.#write();
		const [removed] = messages.splice(position, 1);
		const index = this.#writeIndex();
		if (removed) index.delete(removed.id);
		for (let at = position; at < messages.length; at += 1) index.set(messages[at]!.id, at);
	}

	/** Keeps the first `length` messages. */
	truncate(length: number): void {
		if (length >= this.messages.length) return;
		const messages = this.#write();
		const index = this.#writeIndex();
		for (const message of messages.splice(length)) index.delete(message.id);
	}

	#write(): SessionMessageInfo[] {
		this.#messages ??= this.#base.slice();
		return this.#messages;
	}

	#readIndex(): ReadonlyMap<string, number> {
		if (this.#index) return this.#index;
		this.#baseIndex ??= indexMessages(this.#base);
		return this.#baseIndex;
	}

	#writeIndex(): Map<string, number> {
		this.#index ??= new Map(this.#readIndex());
		return this.#index;
	}
}

/** A message id derived from its event's id, as kilo2's projector derives it. */
export const messageIdFromEvent = (eventId: string | undefined): string =>
	eventId ? eventId.replace(/^evt_/, "msg_") : `msg_local_${Date.now().toString(36)}`;

const data = <T>(event: KiloEventFrame) => event.data as unknown as T;

const now = (event: KiloEventFrame) => event.created ?? Date.now();

function editAssistant(
	draft: TranscriptDraft,
	messageId: unknown,
	edit: (assistant: Assistant) => Assistant | undefined,
): void {
	if (typeof messageId !== "string") return;
	const position = draft.indexOf(messageId);
	const current = draft.at(position);
	if (current?.type !== "assistant") return;
	const next = edit(current);
	if (next && next !== current) draft.replace(position, next);
}

/** Replaces the last content item matching `match` with `edit(item)`. */
function editContent<T extends Content>(
	assistant: Assistant,
	match: (item: Content) => item is T,
	edit: (item: T) => T | undefined,
): Assistant | undefined {
	for (let index = assistant.content.length - 1; index >= 0; index -= 1) {
		const item = assistant.content[index]!;
		if (!match(item)) continue;
		const next = edit(item);
		if (!next) return undefined;
		const content = assistant.content.slice();
		content[index] = next;
		return { ...assistant, content };
	}
	return undefined;
}

const isText = (item: Content): item is SessionMessageAssistantText => item.type === "text";
const isOpenReasoning = (item: Content): item is SessionMessageAssistantReasoning =>
	item.type === "reasoning" && !item.time?.completed;
const isTool =
	(id: unknown) =>
	(item: Content): item is SessionMessageAssistantTool =>
		item.type === "tool" && item.id === id;

/** The position of the step still streaming, if any. */
const activeAssistantIndex = (messages: Transcript): number => {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index]!;
		if (message.type === "assistant" && !message.time.completed) return index;
	}
	return -1;
};

const lastIndexWhere = (messages: Transcript, match: (message: SessionMessageInfo) => boolean) => {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (match(messages[index]!)) return index;
	}
	return -1;
};

function dropRetry(draft: TranscriptDraft): void {
	const position = activeAssistantIndex(draft.messages);
	const current = draft.at(position);
	if (current?.type !== "assistant" || !current.retry) return;
	const { retry: _retry, ...rest } = current;
	draft.replace(position, rest);
}

/** An item admitted to the session's inbox (`session.inbox.enqueued`). */
export interface InboxItem {
	readonly id: string;
	readonly type: string;
	readonly payload: Readonly<Record<string, unknown>>;
	readonly created: number;
}

/**
 * The inbox item an `session.inbox.enqueued` event admits, as a transcript
 * message (prompts and synthetic notes; compactions get their own message).
 */
export function inboxMessage(item: InboxItem): SessionMessageInfo | undefined {
	if (item.type !== "user" && item.type !== "synthetic") return undefined;
	const { selection: _selection, ...payload } = item.payload as Record<string, unknown>;
	return {
		id: item.id,
		type: item.type,
		...payload,
		time: { created: item.created },
	} as SessionMessageInfo;
}

/** One event folded into `draft`. */
export function foldTranscriptEvent(draft: TranscriptDraft, event: KiloEventFrame): void {
	switch (event.type) {
		case "session.inbox.enqueued": {
			const { inboxID, item } = data<{
				inboxID: string;
				item: { type: string; payload: Record<string, unknown> };
			}>(event);
			const message = inboxMessage({ id: inboxID, ...item, created: now(event) });
			if (!message) return;
			const position = draft.indexOf(inboxID);
			if (position < 0) draft.append(message);
			else draft.replace(position, message);
			return;
		}
		case "session.inbox.delivered": {
			const { inboxID } = data<{ inboxID: string }>(event);
			const position = draft.indexOf(inboxID);
			const current = draft.at(position);
			if (!current) return;
			// Delivered prompts join the transcript where the runner took them.
			draft.remove(position);
			draft.append({
				...current,
				time: { ...current.time, created: now(event) },
			} as SessionMessageInfo);
			return;
		}
		case "session.inbox.cancelled": {
			const position = draft.indexOf(data<{ inboxID: string }>(event).inboxID);
			if (position >= 0) draft.remove(position);
			return;
		}
		case "session.synthetic": {
			const { text, description } = data<{ text: string; description?: string }>(event);
			draft.append({
				id: messageIdFromEvent(event.id),
				type: "synthetic",
				text,
				...(description !== undefined ? { description } : {}),
				...(event.metadata ? { metadata: event.metadata as never } : {}),
				time: { created: now(event) },
			});
			return;
		}
		case "session.instructions.updated": {
			const { text, delta } = data<{ text?: string; delta?: Record<string, unknown> }>(event);
			if (text === undefined) return;
			draft.append({
				id: messageIdFromEvent(event.id),
				type: "system",
				text,
				description: `Instructions updated: ${Object.keys(delta ?? {}).join(", ")}`,
				...(event.metadata ? { metadata: event.metadata as never } : {}),
				time: { created: now(event) },
			});
			return;
		}
		case "session.shell.started": {
			const { shell } = data<{
				shell: {
					id: string;
					command: string;
					status: string;
					exit?: number;
					metadata?: Record<string, unknown>;
				};
			}>(event);
			draft.append({
				id: messageIdFromEvent(event.id),
				type: "shell",
				shellID: shell.id,
				command: shell.command,
				status: shell.status as never,
				...(shell.exit !== undefined ? { exit: shell.exit } : {}),
				...(shell.metadata?.background === true
					? { metadata: { ...event.metadata, background: true } as never }
					: event.metadata
						? { metadata: event.metadata as never }
						: {}),
				time: { created: now(event) },
			});
			return;
		}
		case "session.shell.ended": {
			const { shell, output } = data<{
				shell: { id: string; status: string; exit?: number };
				output?: unknown;
			}>(event);
			const position = lastIndexWhere(
				draft.messages,
				(message) => message.type === "shell" && message.shellID === shell.id,
			);
			const message = draft.at(position);
			if (message?.type !== "shell") return;
			draft.replace(position, {
				...message,
				status: shell.status as never,
				...(shell.exit !== undefined ? { exit: shell.exit } : {}),
				...(output !== undefined ? { output: output as never } : {}),
				time: { ...message.time, completed: now(event) },
			});
			return;
		}
		case "session.step.started": {
			const step = data<{
				assistantMessageID: string;
				agent: string;
				model: Assistant["model"];
				started: number;
				snapshot?: string;
			}>(event);
			const position = draft.indexOf(step.assistantMessageID);
			const existing = draft.at(position);
			if (existing?.type === "assistant") {
				// A retried step starts over in the same message.
				const {
					retry: _retry,
					error: _error,
					finish: _finish,
					rawFinish: _rawFinish,
					native: _native,
					...rest
				} = existing;
				draft.replace(position, {
					...rest,
					agent: step.agent,
					model: step.model,
					time: { created: step.started },
					...(step.snapshot ? { snapshot: { ...existing.snapshot, start: step.snapshot } } : {}),
				});
				return;
			}
			const activePosition = activeAssistantIndex(draft.messages);
			const active = draft.at(activePosition);
			if (active?.type === "assistant") {
				const { retry: _retry, ...rest } = active;
				draft.replace(activePosition, { ...rest, time: { ...active.time, completed: now(event) } });
			}
			draft.append({
				id: step.assistantMessageID,
				type: "assistant",
				agent: step.agent,
				model: step.model,
				...(event.metadata ? { metadata: event.metadata as never } : {}),
				content: [],
				...(step.snapshot ? { snapshot: { start: step.snapshot } } : {}),
				time: { created: step.started },
			});
			return;
		}
		case "session.step.first-token":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => ({
				...assistant,
				time: { ...assistant.time, firstToken: now(event) },
			}));
		case "session.step.streamed":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => ({
				...assistant,
				time: { ...assistant.time, streamed: now(event) },
			}));
		case "session.step.ended": {
			const ended = data<{
				finish: Assistant["finish"];
				rawFinish?: string;
				native?: Assistant["native"];
				cost?: number;
				tokens?: Assistant["tokens"];
				snapshot?: string;
			}>(event);
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => ({
				...assistant,
				...(ended.finish !== undefined ? { finish: ended.finish } : {}),
				...(ended.rawFinish !== undefined ? { rawFinish: ended.rawFinish } : {}),
				...(ended.native !== undefined ? { native: ended.native } : {}),
				...(ended.cost !== undefined ? { cost: ended.cost } : {}),
				...(ended.tokens !== undefined ? { tokens: ended.tokens } : {}),
				...(ended.snapshot ? { snapshot: { ...assistant.snapshot, end: ended.snapshot } } : {}),
				time: { ...assistant.time, completed: now(event) },
			}));
		}
		case "session.step.failed": {
			const failed = data<{
				error: NonNullable<Assistant["error"]>;
				finish?: Assistant["finish"];
				rawFinish?: string;
				native?: Assistant["native"];
				cost?: number;
				tokens?: Assistant["tokens"];
			}>(event);
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => {
				const { retry: _retry, ...rest } = assistant;
				const finish: NonNullable<Assistant["finish"]> = failed.finish ?? "error";
				return {
					...rest,
					finish,
					...(failed.rawFinish !== undefined ? { rawFinish: failed.rawFinish } : {}),
					...(failed.native !== undefined ? { native: failed.native } : {}),
					error: failed.error,
					...(failed.cost !== undefined && failed.tokens !== undefined
						? { cost: failed.cost, tokens: failed.tokens }
						: {}),
					time: { ...assistant.time, completed: now(event) },
				};
			});
		}
		case "session.retry.scheduled": {
			const retry = data<{ attempt: number; at: number; error: unknown }>(event);
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => ({
				...assistant,
				retry: { attempt: retry.attempt, at: retry.at, error: retry.error } as never,
			}));
		}
		case "session.text.started":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => ({
				...assistant,
				content: [...assistant.content, { type: "text", text: "" }],
			}));
		case "session.text.delta":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isText, (text) => ({
					...text,
					text: text.text + String(event.data.delta ?? ""),
				})),
			);
		case "session.text.ended":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isText, (text) => ({
					...text,
					text: String(event.data.text ?? ""),
					...(event.data.native !== undefined ? { native: event.data.native as never } : {}),
				})),
			);
		case "session.reasoning.started":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => ({
				...assistant,
				content: [
					...assistant.content,
					{
						type: "reasoning",
						text: "",
						...(event.data.native !== undefined ? { native: event.data.native as never } : {}),
						time: { created: now(event) },
					},
				],
			}));
		case "session.reasoning.delta":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isOpenReasoning, (reasoning) => ({
					...reasoning,
					text: reasoning.text + String(event.data.delta ?? ""),
				})),
			);
		case "session.reasoning.ended":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isOpenReasoning, (reasoning) => ({
					...reasoning,
					text: String(event.data.text ?? ""),
					...(event.data.native !== undefined ? { native: event.data.native as never } : {}),
					time: { created: reasoning.time?.created ?? now(event), completed: now(event) },
				})),
			);
		case "session.tool.input.started":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) => ({
				...assistant,
				content: [
					...assistant.content,
					{
						type: "tool",
						id: String(event.data.id),
						name: String(event.data.name),
						time: { created: now(event) },
						state: { status: "streaming", input: "" },
					},
				],
			}));
		case "session.tool.input.delta":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isTool(event.data.id), (tool) =>
					tool.state.status === "streaming"
						? {
								...tool,
								state: { ...tool.state, input: tool.state.input + String(event.data.delta ?? "") },
							}
						: undefined,
				),
			);
		case "session.tool.input.ended":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isTool(event.data.id), (tool) =>
					tool.state.status === "streaming"
						? { ...tool, state: { ...tool.state, input: String(event.data.text ?? "") } }
						: undefined,
				),
			);
		case "session.tool.called":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isTool(event.data.id), (tool) => ({
					...tool,
					...(event.data.executed !== undefined
						? { executed: event.data.executed as boolean }
						: {}),
					...(event.data.native !== undefined ? { native: event.data.native as never } : {}),
					time: { ...tool.time, ran: now(event) },
					state: { status: "running", input: event.data.input as never, metadata: {} },
				})),
			);
		case "session.tool.progress":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isTool(event.data.id), (tool) =>
					tool.state.status === "running"
						? { ...tool, state: { ...tool.state, metadata: event.data.metadata as never } }
						: undefined,
				),
			);
		case "session.tool.success":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isTool(event.data.id), (tool) => {
					if (tool.state.status !== "running") return undefined;
					return {
						...tool,
						executed: event.data.executed === true || tool.executed === true,
						...(event.data.native !== undefined
							? { native: { ...tool.native, ...(event.data.native as object) } as never }
							: {}),
						time: { ...tool.time, completed: now(event) },
						state: {
							status: "completed",
							input: tool.state.input,
							metadata: event.data.metadata as never,
							content: event.data.content as never,
						},
					};
				}),
			);
		case "session.tool.failed":
			return editAssistant(draft, event.data.assistantMessageID, (assistant) =>
				editContent(assistant, isTool(event.data.id), (tool) => {
					if (tool.state.status !== "streaming" && tool.state.status !== "running")
						return undefined;
					return {
						...tool,
						executed: event.data.executed === true || tool.executed === true,
						time: { ...tool.time, completed: now(event) },
						state: {
							status: "error",
							error: event.data.error as never,
							input: typeof tool.state.input === "string" ? ({} as never) : tool.state.input,
							...(event.data.metadata !== undefined
								? { metadata: event.data.metadata as never }
								: {}),
							...(event.data.content !== undefined ? { content: event.data.content as never } : {}),
						},
					};
				}),
			);
		case "session.execution.succeeded":
		case "session.execution.failed":
		case "session.execution.interrupted": {
			dropRetry(draft);
			if (event.type === "session.execution.interrupted" && event.data.reason === "shutdown")
				return;
			const outcome =
				event.type === "session.execution.succeeded"
					? "succeeded"
					: event.type === "session.execution.failed"
						? "failed"
						: "interrupted";
			draft.append({
				id: messageIdFromEvent(event.id),
				type: "idle",
				outcome,
				...(event.type === "session.execution.failed" && event.data.error
					? { error: event.data.error as never }
					: {}),
				time: { created: now(event) },
			});
			return;
		}
		case "session.compaction.started": {
			const started = data<{ inputID?: string; reason: string }>(event);
			draft.append({
				id: started.inputID ?? messageIdFromEvent(event.id),
				type: "compaction",
				status: "running",
				reason: started.reason as never,
				summary: "",
				time: { created: now(event) },
			} as SessionMessageInfo);
			return;
		}
		case "session.compaction.delta": {
			const position = runningCompactionIndex(draft.messages);
			const message = draft.at(position);
			if (message?.type !== "compaction" || message.status !== "running") return;
			draft.replace(position, {
				...message,
				summary: message.summary + String(event.data.text ?? ""),
			});
			return;
		}
		case "session.compaction.ended":
		case "session.compaction.failed": {
			const ended = event.data as Record<string, unknown>;
			const position = runningCompactionIndex(draft.messages);
			const current = draft.at(position);
			const base = {
				id:
					current?.id ??
					(typeof ended.inputID === "string" ? ended.inputID : messageIdFromEvent(event.id)),
				type: "compaction" as const,
				reason: ended.reason,
				...(ended.cost !== undefined ? { cost: ended.cost } : {}),
				...(ended.tokens !== undefined ? { tokens: ended.tokens } : {}),
				time: current?.time ?? { created: now(event) },
			};
			const next = (event.type === "session.compaction.ended"
				? {
						...base,
						status: "completed",
						...(ended.model !== undefined ? { model: ended.model } : {}),
						...(ended.native !== undefined ? { native: ended.native } : {}),
						summary: ended.text,
					}
				: { ...base, status: "failed", error: ended.error }) as unknown as SessionMessageInfo;
			if (current) draft.replace(position, next);
			else draft.append(next);
			return;
		}
		case "session.revert.committed": {
			const { to } = data<{ to: string }>(event);
			let position = draft.indexOf(to);
			if (position < 0) position = draft.messages.findIndex((message) => message.id >= to);
			if (position >= 0) draft.truncate(position);
			return;
		}
		default:
			return;
	}
}

const runningCompactionIndex = (messages: Transcript) =>
	lastIndexWhere(
		messages,
		(message) => message.type === "compaction" && message.status === "running",
	);

/** One event applied to a session's transcript; the same array back when it changes nothing. */
export function applyTranscriptEvent(messages: Transcript, event: KiloEventFrame): Transcript {
	const draft = new TranscriptDraft(messages);
	foldTranscriptEvent(draft, event);
	return draft.messages;
}

/** Every event of `events` applied in order. */
export function applyTranscriptEvents(
	messages: Transcript,
	events: readonly KiloEventFrame[],
): Transcript {
	const draft = new TranscriptDraft(messages);
	for (const event of events) foldTranscriptEvent(draft, event);
	return draft.messages;
}

const textCount = (assistant: Assistant, kind: "text" | "reasoning") =>
	assistant.content.reduce((count, item) => (item.type === kind ? count + 1 : count), 0);

/**
 * Whether folding `event` again over `draft` (a snapshot read while the event
 * was on its way) leaves it as if the event were folded once: a snapshot may
 * or may not reflect an event that arrived while it was being read. Setters
 * are safe either way; events that add a part or a message are safe once the
 * snapshot is checked not to hold it; streamed deltas never are (the text the
 * snapshot lacks comes from `LiveParts`, which patches the read).
 */
export function isSafeToReplay(draft: TranscriptDraft, event: KiloEventFrame): boolean {
	const assistantOf = () => {
		const id = event.data.assistantMessageID;
		const message = typeof id === "string" ? draft.at(draft.indexOf(id)) : undefined;
		return message?.type === "assistant" ? message : undefined;
	};
	switch (event.type) {
		case "session.text.delta":
		case "session.reasoning.delta":
		case "session.tool.input.delta":
		case "session.compaction.delta":
			return false;
		case "session.step.started":
			return assistantOf() === undefined;
		case "session.text.started":
		case "session.reasoning.started": {
			const assistant = assistantOf();
			if (!assistant) return false;
			const kind = event.type === "session.text.started" ? "text" : "reasoning";
			const ordinal = event.data.ordinal;
			return typeof ordinal === "number"
				? textCount(assistant, kind) <= ordinal
				: !assistant.time.completed;
		}
		case "session.text.ended":
		case "session.reasoning.ended": {
			const assistant = assistantOf();
			const ordinal = event.data.ordinal;
			const kind = event.type === "session.text.ended" ? "text" : "reasoning";
			// Only the latest part of its kind is addressed; an older one is already whole.
			return (
				!!assistant && (typeof ordinal !== "number" || textCount(assistant, kind) === ordinal + 1)
			);
		}
		case "session.tool.input.started":
			return !assistantOf()?.content.some(
				(item) => item.type === "tool" && item.id === event.data.id,
			);
		case "session.tool.called":
			return !!assistantOf()?.content.some(
				(item) =>
					item.type === "tool" && item.id === event.data.id && item.state.status === "streaming",
			);
		case "session.inbox.delivered":
			// The snapshot holds a delivered prompt where the runner took it.
			return false;
		case "session.compaction.ended":
		case "session.compaction.failed":
			return runningCompactionIndex(draft.messages) >= 0;
		default:
			return true;
	}
}
