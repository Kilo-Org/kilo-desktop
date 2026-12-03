import { useEffect, useState } from "react";

/** "just now", "5 min ago", "2 h ago", then the date. */
export function relativeTime(timestamp: number, now: number): string {
	const seconds = Math.round((now - timestamp) / 1000);
	if (seconds < 45) return "just now";
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	return new Date(timestamp).toLocaleDateString([], { month: "short", day: "numeric" });
}

/** How long something ran: "42s", "3m 05s", "1h 02m". */
export function duration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** The current time, updated every `everyMs` while mounted (one timer per caller). */
export function useNow(everyMs = 30_000): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), everyMs);
		return () => clearInterval(timer);
	}, [everyMs]);
	return now;
}

/** A clock time like "12:05"; "just now" for the last minute. */
export function postTime(timestamp: number, now: number): string {
	if (now - timestamp < 60_000) return "just now";
	return clockTime(timestamp);
}

export const clockTime = (timestamp: number) =>
	new Date(timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Gap between posts that warrants a fresh centered time divider in the feed. */
export const TIME_DIVIDER_GAP_MS = 10 * 60_000;

export function sameLocalDay(a: number, b: number): boolean {
	const left = new Date(a);
	const right = new Date(b);
	return (
		left.getFullYear() === right.getFullYear() &&
		left.getMonth() === right.getMonth() &&
		left.getDate() === right.getDate()
	);
}

/** True at the start of the conversation, across a calendar day change, or after a 10+ minute gap. */
export function shouldShowTimeDivider(
	previousTimestamp: number | undefined,
	timestamp: number,
): boolean {
	if (previousTimestamp === undefined) return true;
	if (!sameLocalDay(previousTimestamp, timestamp)) return true;
	return timestamp - previousTimestamp >= TIME_DIVIDER_GAP_MS;
}

/** Label for a feed time divider: "Today 12:02" at the start / day change, "12:19" mid-day. */
export function timeDividerLabel(timestamp: number, now: number, includeDay: boolean): string {
	const time = clockTime(timestamp);
	if (!includeDay) return time;
	if (sameLocalDay(timestamp, now)) return `Today ${time}`;
	const yesterday = new Date(now);
	yesterday.setDate(yesterday.getDate() - 1);
	if (sameLocalDay(timestamp, yesterday.getTime())) return `Yesterday ${time}`;
	const date = new Date(timestamp).toLocaleDateString([], { month: "short", day: "numeric" });
	return `${date} ${time}`;
}
