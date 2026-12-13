import { afterEach, describe, expect, it, vi } from "vitest";

import {
	clearKnownPages,
	getKnownPage,
	rememberPages,
	subscribeKnownPages,
} from "./page-title-cache";

afterEach(clearKnownPages);

describe("page-title-cache", () => {
	it("remembers page titles and urls by id and merges updates without dropping known fields", () => {
		rememberPages([
			{
				id: "page-1",
				title: "Architecture",
				url: "https://draft.quill.pub/p/page-1/Architecture",
			},
		]);
		rememberPages([
			{
				id: "page-1",
				url: "https://draft.quill.pub/p/page-1",
			},
		]);

		expect(getKnownPage("page-1")).toEqual({
			title: "Architecture",
			url: "https://draft.quill.pub/p/page-1/Architecture",
		});
	});

	it("updates title when a page is renamed and notifies subscribers only on real changes", () => {
		const listener = vi.fn();
		const unsubscribe = subscribeKnownPages(listener);

		rememberPages([{ id: "page-1", title: "Draft" }]);
		expect(listener).toHaveBeenCalledTimes(1);

		rememberPages([{ id: "page-1", title: "Draft" }]);
		expect(listener).toHaveBeenCalledTimes(1);

		rememberPages([{ id: "page-1", title: "Published" }]);
		expect(listener).toHaveBeenCalledTimes(2);
		expect(getKnownPage("page-1")?.title).toBe("Published");

		unsubscribe();
		rememberPages([{ id: "page-2", title: "Other" }]);
		expect(listener).toHaveBeenCalledTimes(2);
	});
});
