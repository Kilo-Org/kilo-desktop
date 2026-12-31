import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	DEFAULT_WORK_SESSION_TITLE,
	type WorkSession,
	WorkSessions,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { type ActivityState, type Card, Tasks } from "../contracts";

/** A row in Activity: a task, the work session started from it, or a work session on its own. */
export interface Item {
	/** The task's id, or the work session's when no task started it. */
	readonly id: string;
	readonly title: string;
	readonly card?: Card;
	readonly session?: WorkSession;
	/** When its snooze ends; null when only the person ends it. */
	readonly snoozedUntil?: number | null;
}

/** Where an item stands. */
export type Section = "todo" | "in-progress" | "snoozed" | "done";

/** The sections each tab shows, in order. */
export const TABS = {
	active: ["todo", "in-progress"],
	snoozed: ["snoozed"],
	done: ["done"],
} as const satisfies Record<string, readonly Section[]>;
export type Tab = keyof typeof TABS;

export type Sections = Readonly<Record<Section, readonly Item[]>>;

const sessionTitle = ({ title, titleSource }: WorkSession) =>
	titleSource === "default" ? DEFAULT_WORK_SESSION_TITLE : title;

function sectionOf({ card, session, snoozedUntil }: Item): Section {
	if (session ? session.archived : card?.archivedAt !== undefined) return "done";
	if (snoozedUntil !== undefined) return "snoozed";
	return session ? "in-progress" : "todo";
}

const doneAt = ({ card, session }: Item) =>
	session ? session.archiveChangedAt || session.updatedAt : (card?.archivedAt ?? 0);

const bySection: Record<Section, (a: Item, b: Item) => number> = {
	/** What the person added first, newest on top, then suggestions by rank. */
	todo: ({ card: a }, { card: b }) =>
		Number(b!.manual ?? false) - Number(a!.manual ?? false) ||
		(a!.manual ? b!.updatedAt - a!.updatedAt : b!.score - a!.score),
	"in-progress": (a, b) => b.session!.updatedAt - a.session!.updatedAt,
	snoozed: (a, b) => (a.snoozedUntil ?? Infinity) - (b.snoozedUntil ?? Infinity) || 0,
	done: (a, b) => doneAt(b) - doneAt(a),
};

/**
 * Where every task and work session stands. A work session a task started shows as that task.
 * With `known`, one that no task started shows only if it is in there.
 */
export function arrangeItems(
	{ cards, snoozed }: Pick<ActivityState, "cards" | "snoozed">,
	sessions: readonly WorkSession[],
	known?: ReadonlySet<string>,
): Sections {
	const unclaimed = new Map(sessions.map((session) => [session.id, session]));
	const snoozeOf = (id: string) => {
		const snooze = snoozed[id];
		return snooze && { snoozedUntil: snooze.until };
	};
	const tasks = cards
		.filter(({ deleted }) => !deleted)
		.map((card): Item => {
			const session = card.workSessionId ? unclaimed.get(card.workSessionId) : undefined;
			if (session) unclaimed.delete(session.id);
			return {
				id: card.id,
				title: card.title,
				card,
				...(session && { session }),
				...snoozeOf(card.id),
			};
		});
	const others = [...unclaimed.values()]
		.filter(({ id }) => !known || known.has(id))
		.map((session): Item => ({
			id: session.id,
			title: sessionTitle(session),
			session,
			...snoozeOf(session.id),
		}));
	const items = [...tasks, ...others];
	const inSection = (section: Section) =>
		items.filter((item) => sectionOf(item) === section).sort(bySection[section]);
	return {
		todo: inSection("todo"),
		"in-progress": inSection("in-progress"),
		snoozed: inSection("snoozed"),
		done: inSection("done"),
	};
}

const NO_SESSIONS: readonly WorkSession[] = [];

/** Every item by section, or null without Activity's main half. `known` is `arrangeItems`'. */
export function useItems(known?: ReadonlySet<string>): Sections | null {
	const state = useDomainObjectState(Tasks, (value) => value);
	const sessions = useDomainObjectState(WorkSessions, (value) => value.workSessions);
	return state ? arrangeItems(state, sessions ?? NO_SESSIONS, known) : null;
}
