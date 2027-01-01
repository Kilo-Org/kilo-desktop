/** Earlier visits to Reading Mode on this device. */
export interface Visits {
	readonly count: number;
	readonly lastEnteredAt: number | null;
	readonly lastExitedAt: number | null;
}

const KEY = "kilo.work-sessions/reading-visits";
const NONE: Visits = { count: 0, lastEnteredAt: null, lastExitedAt: null };

const timeOf = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * A tally of visits, kept in localStorage only to derive bucketed telemetry
 * fields (first visit, lifetime visits, time since the last); the values are
 * never sent. Only the main window has Reading Mode, so nothing else writes
 * it. Where storage fails, every visit counts as the first.
 */
export function readVisits(): Visits {
	try {
		const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Visits> | null;
		const count = stored?.count;
		return {
			count: Number.isInteger(count) && count! >= 0 ? count! : 0,
			lastEnteredAt: timeOf(stored?.lastEnteredAt),
			lastExitedAt: timeOf(stored?.lastExitedAt),
		};
	} catch {
		return NONE;
	}
}

/** Counts a visit; answers the tally from before it. */
export function countVisit(now: number): Visits {
	const before = readVisits();
	write({ ...before, count: before.count + 1, lastEnteredAt: now });
	return before;
}

export function noteVisitEnded(now: number): void {
	write({ ...readVisits(), lastExitedAt: now });
}

function write(visits: Visits): void {
	try {
		localStorage.setItem(KEY, JSON.stringify(visits));
	} catch {
		// Telemetry detail only.
	}
}
