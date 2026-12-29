export interface SnoozeChoice {
	readonly label: string;
	/** Null until the person ends it. */
	readonly until: Date | null;
	/** Shown beside the label: the time, and the day when it isn't today or tomorrow. */
	readonly hint?: string;
}

const HOUR_MS = 3_600_000;
const MORNING = 9;
const EVENING = 18;
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekdayClock = new Intl.DateTimeFormat(undefined, {
	weekday: "short",
	hour: "numeric",
	minute: "2-digit",
});

function at(now: Date, days: number, hour: number) {
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
}

export const tomorrowMorning = (now: Date) => at(now, 1, MORNING);

export function snoozeChoices(now: Date): SnoozeChoice[] {
	const evening = at(now, 0, EVENING);
	const today = [
		{ label: "In 1 hour", until: new Date(now.getTime() + HOUR_MS) },
		{ label: "In 3 hours", until: new Date(now.getTime() + 3 * HOUR_MS) },
		...(evening > now ? [{ label: "This evening", until: evening }] : []),
	].sort((a, b) => a.until.getTime() - b.until.getTime());
	const daysToMonday = (8 - now.getDay()) % 7 || 7;
	const nextWeek = at(now, daysToMonday, MORNING);
	return [
		...[...today, { label: "Tomorrow", until: tomorrowMorning(now) }].map((choice) => ({
			...choice,
			hint: clock.format(choice.until),
		})),
		{ label: "Next week", until: nextWeek, hint: weekdayClock.format(nextWeek) },
		{ label: "Indefinitely", until: null },
	];
}

/** The value a `datetime-local` input takes, which is local time without a zone. */
export function toLocalInput(date: Date) {
	const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
	return local.toISOString().slice(0, 16);
}
