import { describe, expect, it } from "vitest";

import { assistant, text, tool, user } from "../runtime/store/test-fixtures";
import { storedTurnEntries } from "./conversation-map-turns";

describe("storedTurnEntries", () => {
	it("names each prompt's turn by what it asked and previews what it answered", () => {
		const entries = storedTurnEntries([
			user("msg_1", "# Fix the login form\nIt rejects valid emails"),
			assistant("msg_2", [tool("call_1", "read")]),
			assistant("msg_3", [text("Fixed the email check.")]),
			user("msg_4", "Now add a test"),
		]);

		expect(entries).toEqual([
			{ id: "msg_1", title: "Fix the login form", preview: "Fixed the email check." },
			{ id: "msg_4", title: "Now add a test" },
		]);
	});

	it("labels a prompt without text, and keeps a turn's entry while its messages are the same", () => {
		const prompt = user("msg_1", "", {
			files: [{ data: "", mime: "image/png", source: { type: "file", path: "a.png" } as never }],
		});
		const answer = assistant("msg_2", [text("A cat.")]);

		const [first] = storedTurnEntries([prompt, answer]);
		const [again] = storedTurnEntries([prompt, answer]);

		expect(first).toEqual({ id: "msg_1", title: "Image", preview: "A cat." });
		expect(again).toBe(first);
	});
});
