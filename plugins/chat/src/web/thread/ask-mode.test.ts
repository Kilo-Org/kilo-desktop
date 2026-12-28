import { describe, expect, it } from "vitest";

import { askTurnNeedsCode, turnChangedFiles } from "./ask-mode";
import type { TurnPart } from "./unverified-completion";

const text = (value: string): TurnPart => ({ type: "text", text: value });
const tool = (toolName: string, extra: Partial<TurnPart> = {}): TurnPart => ({
	type: "tool-call",
	toolName,
	result: "ok",
	isError: false,
	...extra,
});
const COMPLETE = { type: "complete" } as const;

describe("askTurnNeedsCode", () => {
	it.each([
		"I can't create files in Ask mode — this mode is read-only.",
		"I can't create files in Ask mode — it's read-only, so I won't write `anaconda.txt`.",
		"This needs an edit. Would you like me to switch to a code-savvy agent?",
		"To do this, switch to **Code** mode and send the same request.",
		"That is an implementation task; I suggest switching to a different agent.",
	])("is a refusal when the agent says it can't, or offers to switch: %j", (reply) => {
		expect(askTurnNeedsCode([text(reply)], COMPLETE)).toBe("refusal");
	});

	it.each([
		'File `kilo.txt` created in `/Users/me/project` with content "hello".',
		"File `kilo.txt` created successfully.",
	])("is a claim when the agent says it did it: %j", (reply) => {
		const blocked = tool("bash", { isError: true });
		expect(askTurnNeedsCode([blocked, text(reply)], COMPLETE)).toBe("claim");
	});

	it.each([
		"The file `ask2.txt` could not be created due to tool limitations. The content is:\n\nhello",
		"The file couldn't be written.",
		"`src/app.ts` was not updated because the command was blocked.",
		"Failed to create the file.",
		"Unable to write to kilo.txt.",
	])("is a refusal when a blocked turn says the change didn't happen: %j", (reply) => {
		expect(askTurnNeedsCode([tool("bash", { isError: true }), text(reply)], COMPLETE)).toBe(
			"refusal",
		);
	});

	it.each([
		"The error means the file could not be created.",
		"npm failed to create the lockfile because the disk is full.",
	])("is null when it explains an error and nothing was blocked: %j", (reply) => {
		expect(askTurnNeedsCode([tool("bash"), tool("read"), text(reply)], COMPLETE)).toBeNull();
	});

	it("is a refusal when Ask blocked a write, whatever the reply says", () => {
		const blocked = tool("bash", {
			isError: true,
			args: { command: 'Write /projects/app/ask5.txt "hi there"' },
		});
		const answer = text('File `ask5.txt` content is "hi there".');
		expect(askTurnNeedsCode([blocked, answer], COMPLETE)).toBe("refusal");
	});

	it("doesn't count Ask's commands as work, since they are read-only", () => {
		const parts = [tool("bash"), tool("read"), text("I can't create files in Ask mode.")];
		expect(askTurnNeedsCode(parts, COMPLETE)).toBe("refusal");
	});

	it.each([
		"The project uses Python 3.12.",
		"Toggle the setting to switch to dark mode.",
		"The function switches to another branch.",
		"Hi! What can I help you with today?\n\nI'm in Ask mode, so I'll answer questions without modifying your project. If you'd like me to actually edit files or run changes, switch to a different agent.",
		"Here is the prompt text:\n\n```md\nSwitch to Code mode to edit files.\n```",
		"Here is the error handler:\n\n```ts\nthrow new Error('The file could not be created.');\n```",
	])("is null for an answer: %j", (reply) => {
		expect(askTurnNeedsCode([tool("bash", { isError: true }), text(reply)], COMPLETE)).toBeNull();
	});

	it("is null when a tool changed something, or the turn didn't finish", () => {
		const claim = text("File kilo.txt created.");
		expect(askTurnNeedsCode([tool("acme_create_file"), claim], COMPLETE)).toBeNull();
		expect(askTurnNeedsCode([claim], { type: "running" })).toBeNull();
		expect(askTurnNeedsCode([claim], undefined)).toBeNull();
	});
});

describe("turnChangedFiles", () => {
	it("counts a command only outside Ask", () => {
		expect(turnChangedFiles([tool("bash")], "code")).toBe(true);
		expect(turnChangedFiles([tool("bash")], "ask")).toBe(false);
		expect(turnChangedFiles([tool("edit")], "ask")).toBe(true);
	});
});
