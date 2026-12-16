import { describe, expect, it } from "vitest";

import { isChatTemplateError, needsStrictHistory, strictChatHistory } from "./strict-chat-history";

describe("strictChatHistory", () => {
	it("merges back-to-back turns and every system message into alternating turns", () => {
		expect(
			strictChatHistory([
				{ role: "system", content: "Kilo prompt" },
				{ role: "user", content: "Read a.ts" },
				{
					role: "assistant",
					content: "Reading.",
					tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "" } }],
				},
				{ role: "tool", tool_call_id: "c1", content: [{ type: "text", text: "const a = 1;" }] },
				{ role: "system", content: "Reminder" },
				{ role: "user", content: "Thanks" },
				{ role: "assistant", content: "Step one." },
				{ role: "assistant", content: "Step two." },
			]),
		).toEqual([
			{ role: "system", content: "Kilo prompt\n\nReminder" },
			{ role: "user", content: "Read a.ts" },
			{ role: "assistant", content: "[Called tool read]\n\nReading." },
			{ role: "user", content: "[Result of tool read]\nconst a = 1;\n\nThanks" },
			{ role: "assistant", content: "Step one.\n\nStep two." },
		]);
	});

	it("opens with a user turn when the history starts with the assistant", () => {
		expect(
			strictChatHistory([
				{ role: "system", content: "s" },
				{ role: "user", content: "" },
				{ role: "assistant", content: "Hi there." },
				{ role: "user", content: "Hello" },
			]),
		).toEqual([
			{ role: "system", content: "s" },
			{ role: "user", content: "[Conversation continues]" },
			{ role: "assistant", content: "Hi there." },
			{ role: "user", content: "Hello" },
		]);
	});

	it("keeps image parts as a part list", () => {
		const image = { type: "image_url", image_url: { url: "data:image/png;base64,AA" } };
		expect(
			strictChatHistory([
				{ role: "user", content: [{ type: "text", text: "Look" }, image] },
				{ role: "user", content: "and this" },
			]),
		).toEqual([
			{
				role: "user",
				content: [{ type: "text", text: "Look" }, image, { type: "text", text: "and this" }],
			},
		]);
	});
});

describe("needsStrictHistory", () => {
	it("is false for an alternating history without tools", () => {
		expect(
			needsStrictHistory([
				{ role: "system", content: "s" },
				{ role: "user", content: "a" },
				{ role: "assistant", content: "b" },
				{ role: "user", content: "c" },
			]),
		).toBe(false);
	});

	it("is true for tool turns, repeated roles or a late system message", () => {
		expect(needsStrictHistory([{ role: "user" }, { role: "tool" }])).toBe(true);
		expect(needsStrictHistory([{ role: "user" }, { role: "assistant", tool_calls: [] }])).toBe(
			true,
		);
		expect(needsStrictHistory([{ role: "user" }, { role: "user" }])).toBe(true);
		expect(needsStrictHistory([{ role: "user" }, { role: "system" }])).toBe(true);
	});

	it("is true when the first turn after the system messages is not the user's", () => {
		expect(needsStrictHistory([{ role: "system" }, { role: "assistant" }, { role: "user" }])).toBe(
			true,
		);
	});
});

describe("isChatTemplateError", () => {
	it("recognises llama.cpp's template failures only", () => {
		expect(
			isChatTemplateError(
				"Unable to generate parser for this template. Jinja Exception: Conversation roles must alternate user/assistant",
			),
		).toBe(true);
		expect(isChatTemplateError("the request exceeds the available context size")).toBe(false);
	});
});
