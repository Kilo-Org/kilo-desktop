import { describe, expect, it } from "vitest";

import { lacksToolCalling } from "./tool-calling";

const catalog = { modelId: "m", quantizationId: "m-q4" };
const entry = (toolCalling: boolean | undefined) => ({
	capabilities: { chat: true, embedding: false, vision: false, toolCalling },
});

describe("lacksToolCalling", () => {
	it("is true when the download saved that the model has no tool calling", () => {
		expect(lacksToolCalling({ catalog: { ...catalog, toolCalling: false } })).toBe(true);
	});

	it("prefers the catalog's current entry, the freshest answer, over the saved one", () => {
		expect(lacksToolCalling({ catalog: { ...catalog, toolCalling: true } }, entry(false))).toBe(
			true,
		);
		expect(lacksToolCalling({ catalog: { ...catalog, toolCalling: false } }, entry(true))).toBe(
			false,
		);
		expect(
			lacksToolCalling({ catalog: { ...catalog, toolCalling: false } }, entry(undefined)),
		).toBe(false);
	});

	it("falls back to the catalog entry for older downloads", () => {
		expect(lacksToolCalling({ catalog }, entry(false))).toBe(true);
		expect(lacksToolCalling({ catalog }, entry(true))).toBe(false);
	});

	it("never locks imported files or unknown capabilities", () => {
		expect(lacksToolCalling({}, entry(false))).toBe(false);
		expect(lacksToolCalling({ catalog })).toBe(false);
		expect(lacksToolCalling({ catalog }, entry(undefined))).toBe(false);
	});
});
