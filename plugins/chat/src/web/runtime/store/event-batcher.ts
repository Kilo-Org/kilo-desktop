import type { KiloServerEvent } from "./events";

/*
 * Collects the window's events for EVENT_BATCH_INTERVAL_MS and hands them on
 * as one batch: a model streams 50–150 tokens a second and a network read
 * often carries several, and the store commits each batch once (one
 * notification per session it touched), however many events it holds.
 *
 * - Every event waits, not only streamed deltas: the store buffers what
 *   arrives while a session's snapshot is being read (`ChatStore`), so the
 *   timing of a batch against history reads no longer matters.
 * - Order is kept. A streamed delta joins the event queued just before it
 *   when that is a delta of the same type into the same part (session,
 *   assistant message, part ordinal, and tool call for tool input), so a
 *   burst of tokens folds into the transcript as one delta.
 * - The flush is a timer, not an animation frame: a hidden window gets no
 *   frames, and its queue would grow without bound.
 */

export const EVENT_BATCH_INTERVAL_MS = 16;

/** The streamed deltas, each with the field its text is in. */
const DELTA_TEXT: ReadonlyMap<string, "delta" | "text"> = new Map([
	["session.text.delta", "delta"],
	["session.reasoning.delta", "delta"],
	["session.tool.input.delta", "delta"],
	["session.compaction.delta", "text"],
]);

const targetOf = (event: KiloServerEvent): string =>
	[
		event.type,
		event.sessionId,
		event.data.assistantMessageID,
		event.data.ordinal,
		event.type === "session.tool.input.delta" ? event.data.id : undefined,
	].join("\n");

/** `next` joined onto `previous` when both are deltas streaming into the same part, else null. */
export function joinDeltas(
	previous: KiloServerEvent,
	next: KiloServerEvent,
): KiloServerEvent | null {
	const field = DELTA_TEXT.get(next.type);
	if (!field || previous.type !== next.type || targetOf(previous) !== targetOf(next)) return null;
	const before = previous.data[field];
	const after = next.data[field];
	if (typeof before !== "string" || typeof after !== "string") return null;
	return { ...previous, data: { ...previous.data, [field]: before + after } };
}

export interface EventBatcher {
	/** Queues `event` for the next batch. */
	push(event: KiloServerEvent): void;
	/** Delivers what's queued now. */
	flush(): void;
	dispose(): void;
}

export function createEventBatcher(
	deliver: (batch: readonly KiloServerEvent[]) => void,
	intervalMs = EVENT_BATCH_INTERVAL_MS,
): EventBatcher {
	let queue: KiloServerEvent[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;

	const flush = () => {
		clearTimeout(timer);
		timer = undefined;
		if (queue.length === 0) return;
		const batch = queue;
		queue = [];
		try {
			deliver(batch);
		} catch (error) {
			console.error("[kilo.chat] Applying an event batch threw", error);
		}
	};

	return {
		push(event) {
			const last = queue.at(-1);
			const joined = last ? joinDeltas(last, event) : null;
			if (joined) queue[queue.length - 1] = joined;
			else queue.push(event);
			timer ??= setTimeout(flush, intervalMs);
		},
		flush,
		dispose() {
			clearTimeout(timer);
			timer = undefined;
			queue = [];
		},
	};
}
