import { describe, expect, it } from "vitest";

import {
	clockTime,
	shouldShowTimeDivider,
	TIME_DIVIDER_GAP_MS,
	timeDividerLabel,
} from "./swarm-time";

describe("feed time dividers", () => {
	const base = new Date(2026, 10, 11, 12, 2).getTime();

	it("shows a divider at the start, after a 10+ minute gap, or across a day change", () => {
		expect(shouldShowTimeDivider(undefined, base)).toBe(true);
		expect(shouldShowTimeDivider(base, base + TIME_DIVIDER_GAP_MS - 1)).toBe(false);
		expect(shouldShowTimeDivider(base, base + TIME_DIVIDER_GAP_MS)).toBe(true);
		const nextDay = new Date(2026, 10, 12, 0, 1).getTime();
		const lateNight = new Date(2026, 10, 11, 23, 59).getTime();
		expect(shouldShowTimeDivider(lateNight, nextDay)).toBe(true);
	});

	it("labels the start divider with the day and later same-day dividers with clock time only", () => {
		const now = new Date(2026, 10, 11, 12, 30).getTime();
		expect(timeDividerLabel(base, now, true)).toBe(`Today ${clockTime(base)}`);
		expect(timeDividerLabel(base, now, false)).toBe(clockTime(base));

		const yesterday = new Date(2026, 10, 10, 14, 15).getTime();
		expect(timeDividerLabel(yesterday, now, true)).toBe(`Yesterday ${clockTime(yesterday)}`);
	});
});
