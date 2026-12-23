import { afterEach, describe, expect, it, vi } from "vitest";

import {
	clearKnownPages,
	getKnownPage,
	rememberCallPages,
	rememberPages,
	subscribeKnownPages,
} from "./page-title-cache";

afterEach(clearKnownPages);

describe("page-title-cache", () => {
	it("remembers page titles and urls scoped by server and id without dropping known fields", () => {
		rememberPages("pages", [
			{
				id: "page-1",
				title: "Architecture",
				url: "https://draft.quill.pub/p/page-1/Architecture",
			},
		]);
		rememberPages("pages", [
			{
				id: "page-1",
				url: "https://draft.quill.pub/p/page-1",
			},
		]);

		expect(getKnownPage("pages", "page-1")).toEqual({
			title: "Architecture",
			url: "https://draft.quill.pub/p/page-1/Architecture",
		});
	});

	it("isolates cached titles and urls across different Pages MCP server aliases", () => {
		rememberPages("pages", [
			{
				id: "page-1",
				title: "Production Doc",
				url: "https://draft.quill.pub/p/page-1/Production-Doc",
			},
		]);
		rememberPages("pagesdev", [
			{
				id: "page-1",
				title: "Staging Doc",
				url: "https://pages-dev.kiloapps.io/p/page-1/Staging-Doc",
			},
		]);

		expect(getKnownPage("pages", "page-1")).toEqual({
			title: "Production Doc",
			url: "https://draft.quill.pub/p/page-1/Production-Doc",
		});
		expect(getKnownPage("pagesdev", "page-1")).toEqual({
			title: "Staging Doc",
			url: "https://pages-dev.kiloapps.io/p/page-1/Staging-Doc",
		});
		expect(getKnownPage("localpages", "page-1")).toBeUndefined();
	});

	it("updates title when a page is renamed and notifies subscribers only on real changes", () => {
		const listener = vi.fn();
		const unsubscribe = subscribeKnownPages(listener);

		rememberPages("pages", [{ id: "page-1", title: "Draft" }]);
		expect(listener).toHaveBeenCalledTimes(1);

		rememberPages("pages", [{ id: "page-1", title: "Draft" }]);
		expect(listener).toHaveBeenCalledTimes(1);

		rememberPages("pages", [{ id: "page-1", title: "Published" }]);
		expect(listener).toHaveBeenCalledTimes(2);
		expect(getKnownPage("pages", "page-1")?.title).toBe("Published");

		unsubscribe();
		rememberPages("pages", [{ id: "page-2", title: "Other" }]);
		expect(listener).toHaveBeenCalledTimes(2);
	});

	it("ignores re-applied snapshots for the same toolCallId so remounted older rows do not overwrite newer titles", () => {
		rememberCallPages("call-old", "pages", [{ id: "page-1", title: "Draft" }]);
		rememberCallPages("call-new", "pages", [{ id: "page-1", title: "Published" }]);
		// Older row re-renders or remounts with its original snapshot.
		rememberCallPages("call-old", "pages", [{ id: "page-1", title: "Draft" }]);

		expect(getKnownPage("pages", "page-1")?.title).toBe("Published");
	});
});
