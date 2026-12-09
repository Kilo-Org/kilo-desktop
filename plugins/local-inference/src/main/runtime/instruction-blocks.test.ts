import { describe, expect, it } from "vitest";

import { DESKTOP_CONTEXT_END, DESKTOP_CONTEXT_START } from "@kilo-desktop/plugin-chat/contracts";

import {
	extractInstructionBlocks,
	localInstructionsBudget,
	localSystemContent,
	MAX_LOCAL_INSTRUCTIONS_CHARS,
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

	it("ends a block at Kilo Desktop's context lines, whichever order Kilo joins the prompts in", () => {
		const desktop = [
			DESKTOP_CONTEXT_START,
			"Workspace context for this session:",
			"## Showing visuals\nCall desktop_chat_html_render.",
			"Instructions from: /lib/AGENTS.md\nBe terse.",
			DESKTOP_CONTEXT_END,
		].join("\n\n");
		const kilo = "You are Kilo.\n\nInstructions from: /app/AGENTS.md\nUse tabs.";
		const expected = [
			"Instructions from: /app/AGENTS.md\nUse tabs.",
			"Instructions from: /lib/AGENTS.md\nBe terse.",
		];

		expect(
			extractInstructionBlocks([{ role: "system", content: `${kilo}\n\n${desktop}` }]),
		).toEqual(expected);
		expect(
			extractInstructionBlocks([
				{
					role: "system",
					content: `${desktop}\n\n${kilo.replace("You are Kilo.", "Agent prompt.")}`,
				},
			]),
		).toEqual(expected.toReversed());
		expect(
			extractInstructionBlocks([
				{ role: "system", content: `${desktop}\n\nAgent prompt with tools.` },
			]).join("\n"),
		).not.toContain("tools");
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

	it("caps the instruction blocks at the given budget", () => {
		const block = `Instructions from: /a\n${"x".repeat(5_000)}`;
		const content = localSystemContent(BASE, [block], 3_000);

		expect(content.length).toBeLessThan(BASE.length + 3_000 + 200);
		expect(content).toContain("3000-character budget");
	});
});

describe("localInstructionsBudget", () => {
	it("gives instructions a quarter of the model's context", () => {
		expect(localInstructionsBudget(8_192)).toBe(Math.floor(8_192 * 0.25 * 3.5));
	});

	it("assumes llama-server's 4096-token context when the model sets none", () => {
		expect(localInstructionsBudget(undefined)).toBe(localInstructionsBudget(4_096));
	});

	it("never passes the overall cap on large contexts", () => {
		expect(localInstructionsBudget(1_000_000)).toBe(MAX_LOCAL_INSTRUCTIONS_CHARS);
	});
});
