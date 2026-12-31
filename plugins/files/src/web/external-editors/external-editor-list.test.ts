import { afterEach, describe, expect, it, vi } from "vitest";

import { createFilesQueryClient } from "../files.js";
import {
	cachedInstalledEditors,
	externalEditorsQuery,
	type ExternalEditorsHandle,
} from "./external-editor-list.js";

const editors = {
	methods: { list: async () => ({ editors: ["vscode", "cursor"] }) },
} as unknown as ExternalEditorsHandle;

afterEach(() => {
	vi.useRealTimers();
});

describe("the installed editors cache", () => {
	it("keeps a prefetched list for the window, with nothing observing it", async () => {
		vi.useFakeTimers();
		const queries = createFilesQueryClient();

		await queries.prefetchQuery(externalEditorsQuery(editors));
		await vi.advanceTimersByTimeAsync(60 * 60_000);

		expect(cachedInstalledEditors(queries)).toEqual(["cursor", "vscode"]);
	});
});
