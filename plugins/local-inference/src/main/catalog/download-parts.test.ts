import { describe, expect, it } from "vitest";

import { planParts } from "./download-parts";

const production = {
	targetParts: 16,
	minPartBytes: 100_000_000,
	maxPartBytes: 1_000_000_000,
};

describe("planParts", () => {
	it("keeps a file at or below the minimum part size as one part", () => {
		expect(planParts(100_000_000, production)).toEqual([
			{ start: 0, end: 100_000_000, completed: 0 },
		]);
	});

	it("uses minimum-sized parts for a file too small to fill the target count", () => {
		expect(planParts(250_000_000, production)).toEqual([
			{ start: 0, end: 100_000_000, completed: 0 },
			{ start: 100_000_000, end: 200_000_000, completed: 0 },
			{ start: 200_000_000, end: 250_000_000, completed: 0 },
		]);
	});

	it("splits a mid-sized file into the target number of equal parts", () => {
		const parts = planParts(4_900_000_000, production);

		expect(parts).toHaveLength(16);
		expect(parts[0]).toEqual({ start: 0, end: 306_250_000, completed: 0 });
		expect(parts[15]).toEqual({ start: 4_593_750_000, end: 4_900_000_000, completed: 0 });
	});

	it("does not leave a tiny trailing part when the size is not divisible by the target", () => {
		const parts = planParts(4_900_000_001, production);

		expect(parts).toHaveLength(16);
		expect(parts[15]).toEqual({ start: 4_593_750_015, end: 4_900_000_001, completed: 0 });
	});

	it("caps parts at the maximum size for a very large file", () => {
		const parts = planParts(20_500_000_000, production);

		expect(parts).toHaveLength(21);
		expect(parts[19]).toEqual({ start: 19_000_000_000, end: 20_000_000_000, completed: 0 });
		expect(parts[20]).toEqual({ start: 20_000_000_000, end: 20_500_000_000, completed: 0 });
	});
});
