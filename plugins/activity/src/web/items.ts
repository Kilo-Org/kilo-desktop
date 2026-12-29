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

export const TABS = ["todo", "in-progress", "snoozed", "done"] as const;
export type Tab = (typeof TABS)[number];

const sessionTitle = ({ title, titleSource }: WorkSession) =>
	titleSource === "default" ? DEFAULT_WORK_SESSION_TITLE : title;

function tabOf({ card, session, snoozedUntil }: Item): Tab {
	if (session ? session.archived : card?.archivedAt !== undefined) return "done";
	if (snoozedUntil !== undefined) return "snoozed";
	return session ? "in-progress" : "todo";
}

const doneAt = ({ card, session }: Item) =>
	session ? session.archiveChangedAt || session.updatedAt : (card?.archivedAt ?? 0);

const byTab: Record<Tab, (a: Item, b: Item) => number> = {
	/** What the person added first, newest on top, then suggestions by rank. */
	todo: ({ card: a }, { card: b }) =>
		Number(b!.manual ?? false) - Number(a!.manual ?? false) ||
		(a!.manual ? b!.updatedAt - a!.updatedAt : b!.score - a!.score),
	"in-progress": (a, b) => b.session!.updatedAt - a.session!.updatedAt,
	snoozed: (a, b) => (a.snoozedUntil ?? Infinity) - (b.snoozedUntil ?? Infinity) || 0,
	done: (a, b) => doneAt(b) - doneAt(a),
};

/** Where every task and work session stands. A work session a task started shows as that task. */
export function arrangeItems(
	{ cards, snoozed }: Pick<ActivityState, "cards" | "snoozed">,
	sessions: readonly WorkSession[],
): Record<Tab, Item[]> {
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
	const others = Array.from(unclaimed.values(), (session): Item => ({
		id: session.id,
		title: sessionTitle(session),
		session,
		...snoozeOf(session.id),
	}));
	const tabs: Record<Tab, Item[]> = { todo: [], "in-progress": [], snoozed: [], done: [] };
	for (const item of [...tasks, ...others]) tabs[tabOf(item)].push(item);
	for (const tab of TABS) tabs[tab].sort(byTab[tab]);
	return tabs;
}

const NO_SESSIONS: readonly WorkSession[] = [];

/** Every item by tab, or null without Activity's main half. */
export function useItems(): Record<Tab, Item[]> | null {
	const state = useDomainObjectState(Tasks, (value) => value);
	const sessions = useDomainObjectState(WorkSessions, (value) => value.workSessions);
	return state ? arrangeItems(state, sessions ?? NO_SESSIONS) : null;
}
