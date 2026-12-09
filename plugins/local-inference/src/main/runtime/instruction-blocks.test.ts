import { describe, expect, it } from "vitest";

import {
	extractInstructionBlocks,
	MAX_LOCAL_INSTRUCTIONS_CHARS,
	localSystemContent,
} from "./instruction-blocks";

const BASE = "You are local.";

describe("extractInstructionBlocks", () => {
	it("keeps each `Instructions from:` block and drops the rest of the system prompt", () => {
		const blocks = extractInstructionBlocks([
			{
				role: "system",
				content:
					"You are Kilo, a coding agent with many tools.\n\nInstructions from: /app/AGENTS.md\nUse tabs.\n\nInstructions from: /lib/AGENTS.md\nBe terse.",
			},
			{ role: "user", content: "Instructions from: /fake/AGENTS.md\nnot a system message" },
		]);

		expect(blocks).toEqual([
			"Instructions from: /app/AGENTS.md\nUse tabs.",
			"Instructions from: /lib/AGENTS.md\nBe terse.",
		]);
	});

	it("reads system messages given as text parts", () => {
		const blocks = extractInstructionBlocks([
			{
				role: "system",
				content: [
					{ type: "text", text: "Coding rules." },
					{ type: "text", text: "Instructions from: /app/AGENTS.md\nUse tabs." },
				],
			},
		]);

		expect(blocks).toEqual(["Instructions from: /app/AGENTS.md\nUse tabs."]);
	});

	it("finds none in a prompt without instruction files", () => {
		expect(extractInstructionBlocks([{ role: "system", content: "Just Kilo." }])).toEqual([]);
		expect(extractInstructionBlocks("not messages")).toEqual([]);
	});
});

describe("localSystemContent", () => {
	it("is the local prompt alone without instruction files", () => {
		expect(localSystemContent(BASE, [])).toBe(BASE);
	});

	it("follows the local prompt with the instruction blocks", () => {
		expect(localSystemContent(BASE, ["Instructions from: /a\nX"])).toBe(
			`${BASE}\n\nInstructions from: /a\nX`,
		);
	});

	it("caps the instruction blocks, saying so", () => {
		const big = `Instructions from: /a\n${"x".repeat(MAX_LOCAL_INSTRUCTIONS_CHARS)}`;
		const content = localSystemContent(BASE, [big, "Instructions from: /b\nY"]);

		expect(content.length).toBeLessThan(BASE.length + MAX_LOCAL_INSTRUCTIONS_CHARS + 200);
		expect(content).toContain("[Instructions truncated");
		expect(content).not.toContain("Instructions from: /b");
	});
});
