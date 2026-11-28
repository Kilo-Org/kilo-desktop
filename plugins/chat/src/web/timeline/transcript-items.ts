import type { SessionMessageInfo } from "@kilocode/client";

import type { TimelineRow } from "./timeline-rows";

/*
 * What the transcript scroller lists: the timeline's rows, plus a turn's
 * live header ("Working for 12s") and its end (the working indicator while
 * it runs; saved images and the copy/export actions once it settles). Pure,
 * and identity-preserving like the rows: an unchanged row is listed as the
 * same object, and a synthetic item keeps its object while its fields are
 * the same.
 */

/** "Working for …" above a live turn's work. */
export interface TurnWorkingItem {
	readonly type: "TurnWorking";
	readonly key: string;
	readonly turnId: string;
}

/** Below a turn: what it is doing while live, its actions once settled. */
export interface TurnEndItem {
	readonly type: "TurnEnd";
	readonly key: string;
	readonly turnId: string;
	readonly live: boolean;
	/** The turn has assistant output (anything past its prompt). */
	readonly answered: boolean;
}

export type TranscriptItem = TimelineRow | TurnWorkingItem | TurnEndItem;

export interface TranscriptItemsOptions {
	/** The latest turn is live (the session runs it). */
	readonly live: boolean;
	/** The items of the previous build, whose synthetic items are reused. */
	readonly previous?: readonly TranscriptItem[] | undefined;
}

const isTurnRow = (row: TimelineRow) => row.type !== "Compaction" && row.type !== "TurnDivider";

function reuse<T extends TurnWorkingItem | TurnEndItem>(
	item: T,
	previous: ReadonlyMap<string, TranscriptItem>,
): T {
	const before = previous.get(item.key);
	if (!before || before.type !== item.type) return item;
	if (item.type === "TurnEnd") {
		const end = before as TurnEndItem;
		return end.live === item.live && end.answered === item.answered ? (before as T) : item;
	}
	return before as T;
}

/** The scroller's items for `rows` (see the module comment). */
export function buildTranscriptItems(
	rows: readonly TimelineRow[],
	options: TranscriptItemsOptions,
): readonly TranscriptItem[] {
	const previous = new Map<string, TranscriptItem>();
	for (const item of options.previous ?? []) previous.set(item.key, item);
	let latestTurn: string | undefined;
	for (const row of rows) if (isTurnRow(row)) latestTurn = row.turnId;

	const items: TranscriptItem[] = [];
	let index = 0;
	while (index < rows.length) {
		const row = rows[index]!;
		if (!isTurnRow(row)) {
			items.push(row);
			index += 1;
			continue;
		}
		const turnId = row.turnId;
		const live = options.live && turnId === latestTurn;
		let answered = false;
		let headed = false;
		const working = () =>
			reuse({ type: "TurnWorking", key: `working:${turnId}`, turnId } as const, previous);
		if (live && row.type !== "UserMessage") {
			items.push(working());
			headed = true;
		}
		while (index < rows.length && isTurnRow(rows[index]!) && rows[index]!.turnId === turnId) {
			const current = rows[index]!;
			items.push(current);
			if (current.type === "UserMessage") {
				if (live && !headed) {
					items.push(working());
					headed = true;
				}
			} else {
				answered = true;
			}
			index += 1;
		}
		if (live || answered) {
			items.push(
				reuse({ type: "TurnEnd", key: `end:${turnId}`, turnId, live, answered } as const, previous),
			);
		}
	}
	const before = options.previous;
	return before &&
		before.length === items.length &&
		items.every((item, position) => item === before[position])
		? before
		: items;
}

const turnSlices = new WeakMap<readonly SessionMessageInfo[], Map<string, SessionMessageInfo[]>>();

/**
 * A turn's stored messages: from its prompt (or its first step, for a turn
 * with no loaded prompt) up to the next prompt or compaction. Cached per
 * message list.
 */
export function turnMessagesOf(
	messages: readonly SessionMessageInfo[],
	turnId: string,
): readonly SessionMessageInfo[] {
	let byTurn = turnSlices.get(messages);
	const cached = byTurn?.get(turnId);
	if (cached) return cached;
	const start = messages.findIndex((message) => message.id === turnId);
	const slice: SessionMessageInfo[] = [];
	if (start >= 0) {
		slice.push(messages[start]!);
		for (let index = start + 1; index < messages.length; index += 1) {
			const message = messages[index]!;
			if (message.type === "user" || message.type === "compaction") break;
			slice.push(message);
		}
	}
	if (!byTurn) {
		byTurn = new Map();
		turnSlices.set(messages, byTurn);
	}
	byTurn.set(turnId, slice);
	return slice;
}
