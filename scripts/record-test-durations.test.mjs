import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mergeRecorded } from "./record-test-durations.mjs";

describe("mergeRecorded", () => {
	it("replaces remeasured entries and adds new ones", () => {
		const merged = mergeRecorded({ a: 1, b: 2 }, { b: 5, c: 3 }, ["a", "b", "c"]);
		assert.deepEqual(merged, { a: 1, b: 5, c: 3 });
	});

	it("keeps an entry the reports did not measure, so a cached or failed package keeps its weight", () => {
		assert.deepEqual(mergeRecorded({ cached: 40 }, {}, ["cached"]), { cached: 40 });
	});

	it("drops entries for specs and packages that no longer exist", () => {
		assert.deepEqual(mergeRecorded({ deleted: 9, kept: 1 }, { alsoDeleted: 4 }, ["kept"]), {
			kept: 1,
		});
	});

	it("sorts entries, so a refresh only changes the lines whose timings changed", () => {
		assert.deepEqual(Object.keys(mergeRecorded({ b: 1 }, { a: 1, c: 1 }, ["c", "b", "a"])), [
			"a",
			"b",
			"c",
		]);
	});
});
