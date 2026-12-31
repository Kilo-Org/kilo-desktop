import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { countVisit, noteVisitEnded, readVisits } from "./visit-tally";

const KEY = "kilo.work-sessions/reading-visits";
const saved = new Map<string, string>();

beforeEach(() => {
	saved.clear();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => saved.get(key) ?? null,
		setItem: (key: string, value: string) => void saved.set(key, value),
	});
});
afterEach(() => vi.unstubAllGlobals());

describe("the visit tally", () => {
	it("answers the visits before this one, and remembers when the last one ended", () => {
		expect(countVisit(1_000)).toEqual({ count: 0, lastEnteredAt: null, lastExitedAt: null });
		noteVisitEnded(5_000);

		expect(countVisit(9_000)).toEqual({ count: 1, lastEnteredAt: 1_000, lastExitedAt: 5_000 });
		expect(readVisits()).toEqual({ count: 2, lastEnteredAt: 9_000, lastExitedAt: 5_000 });
	});

	it("falls back field by field when what is stored is damaged", () => {
		saved.set(KEY, JSON.stringify({ count: "3", lastEnteredAt: 2_000, lastExitedAt: "soon" }));
		expect(readVisits()).toEqual({ count: 0, lastEnteredAt: 2_000, lastExitedAt: null });

		saved.set(KEY, "{");
		expect(readVisits().count).toBe(0);
	});

	it("never fails a visit when storage does", () => {
		const fail = () => {
			throw new Error("denied");
		};
		vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });

		expect(countVisit(1_000).count).toBe(0);
		expect(() => noteVisitEnded(2_000)).not.toThrow();
	});
});
