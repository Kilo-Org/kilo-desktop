import { afterEach, describe, expect, it } from "vitest";

import { setContributedToolCategories } from "../tools/tool-categories";
import {
	claimsCompletion,
	isUnverifiedCompletion,
	turnDidWork,
	type TurnPart,
} from "./unverified-completion";

const text = (value: string): TurnPart => ({ type: "text", text: value });
const tool = (toolName: string, extra: Partial<TurnPart> = {}): TurnPart => ({
	type: "tool-call",
	toolName,
	result: "ok",
	isError: false,
	...extra,
});
const COMPLETE = { type: "complete" } as const;

afterEach(() => {
	setContributedToolCategories(new Map());
});

describe("turnDidWork", () => {
	it("is false without tool calls", () => {
		expect(turnDidWork([text("Hello")])).toBe(false);
	});

	it("counts successful edits, writes and commands", () => {
		expect(turnDidWork([tool("edit")])).toBe(true);
		expect(turnDidWork([tool("write")])).toBe(true);
		expect(turnDidWork([tool("apply_patch")])).toBe(true);
		expect(turnDidWork([tool("bash")])).toBe(true);
	});

	it("ignores read-only tools", () => {
		expect(
			turnDidWork([
				tool("read"),
				tool("grep"),
				tool("webfetch"),
				tool("todowrite"),
				tool("question"),
				tool("skill"),
			]),
		).toBe(false);
	});

	it("ignores failed and unfinished calls", () => {
		expect(turnDidWork([tool("edit", { isError: true })])).toBe(false);
		expect(turnDidWork([tool("bash", { result: undefined })])).toBe(false);
	});

	it("counts delegations and subagent tools", () => {
		expect(turnDidWork([tool("task")])).toBe(true);
		expect(turnDidWork([tool("board_post")])).toBe(true);
	});

	it("counts unknown and MCP tools", () => {
		expect(turnDidWork([tool("desktop_environments_conda_envs_list")])).toBe(true);
		expect(turnDidWork([tool("mystery")])).toBe(true);
	});

	it("honours contributed read-only categories", () => {
		setContributedToolCategories(new Map([["desktop_notes_search", "searching"]]));
		expect(turnDidWork([tool("desktop_notes_search")])).toBe(false);
	});
});

describe("claimsCompletion", () => {
	it.each([
		"I've added the feature.",
		"I have implemented the endpoint and updated the docs.",
		"I fixed the bug in parser.ts.",
		"Feature added; tests passing.",
		"The changes have been made and the function has been updated.",
		"All tests pass.",
		"Tests passed.",
		"Done! The button now works.",
		"You're all set.",
		"**Summary**\n\n- Added a `retry` option\n- I updated the README",
	])("matches %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(true);
	});

	it.each([
		"Should I add the feature?",
		"I will add the feature next.",
		"I'll fix it once you confirm.",
		"To add a feature, edit main.ts and run the tests.",
		"Make sure the tests pass before you merge.",
		"If the tests pass, the build is green.",
		"Python is a programming language.",
		"Sorry, I made a mistake earlier.",
		"",
	])("does not match %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(false);
	});
});

describe("isUnverifiedCompletion", () => {
	it("flags a claim without work", () => {
		expect(isUnverifiedCompletion([text("Feature added; tests passing.")], COMPLETE)).toBe(true);
	});

	it("flags a claim when every edit failed", () => {
		expect(
			isUnverifiedCompletion(
				[tool("edit", { isError: true }), text("Done. I've updated the file.")],
				COMPLETE,
			),
		).toBe(true);
	});

	it("does not flag a claim backed by work", () => {
		expect(isUnverifiedCompletion([tool("edit"), text("I've added the feature.")], COMPLETE)).toBe(
			false,
		);
		expect(isUnverifiedCompletion([tool("task"), text("Done.")], COMPLETE)).toBe(false);
	});

	it("does not flag a plain answer", () => {
		expect(isUnverifiedCompletion([text("Python 3.12 is the default.")], COMPLETE)).toBe(false);
	});

	it("reads only the last text part", () => {
		expect(
			isUnverifiedCompletion(
				[text("I've added it."), tool("read"), text("Should I continue?")],
				COMPLETE,
			),
		).toBe(false);
		expect(
			isUnverifiedCompletion([text("Let me check."), tool("read"), text("Done.")], COMPLETE),
		).toBe(true);
	});

	it("never flags a turn that is running, stopped or failed", () => {
		const parts = [text("Feature added.")];
		expect(isUnverifiedCompletion(parts, { type: "running" })).toBe(false);
		expect(isUnverifiedCompletion(parts, { type: "incomplete", reason: "cancelled" })).toBe(false);
		expect(isUnverifiedCompletion(parts, { type: "incomplete", reason: "error" })).toBe(false);
		expect(isUnverifiedCompletion(parts, { type: "requires-action" })).toBe(false);
		expect(isUnverifiedCompletion(parts, undefined)).toBe(false);
	});
});
