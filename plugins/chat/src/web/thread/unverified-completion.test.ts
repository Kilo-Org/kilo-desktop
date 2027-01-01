import { afterEach, describe, expect, it } from "vitest";

import { setContributedToolCategories } from "../tools/tool-categories";
import {
	claimsCompletion,
	isActionRefusal,
	isUnverifiedCompletion,
	refusesAction,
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
		'File `kilo.txt` created in `/Users/me/project` with content "hello".',
		"File `kilo.txt` created successfully.",
		"File `src/app.ts` updated.",
		"The file .env is now created.",
		'File "notes.md" successfully created.',
		"File named kilo.txt created.",
		"File kilo.txt updated by adding a line.",
	])("matches a claim that names the file in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(true);
	});

	it.each([
		"The file kilo.txt created by the build script is empty.",
		"No file kilo.txt created yet.",
		"Is the file kilo.txt created?",
		"Once the file kilo.txt is created, run the tests.",
		"The file kilo.txt contains a list of created users.",
	])("does not match a description of a file in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(false);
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

	it.each([
		"Here is the changelog:\n\n```md\n- Added a retry option\n- Fixed the parser\n```",
		"Draft:\n\n~~~\nAll tests pass.\n~~~",
		"Use this message:\n\n```\nfeat: add retry\n\nAdded a retry option.\n```\n\nShould I change it?",
		"## Changed files\n\nThe parser lives in parser.ts.",
		"### Removed in v3\n\nThe old flag is gone.",
		"> I've added the feature.\n\nThat quote is from the issue.",
	])("ignores code blocks, headings and quotes in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(false);
	});

	it.each([
		"Example:\n\n````md\n```md\n- Added a retry option\n```\n````",
		"Example:\n\n~~~\n```\nAll tests pass.\n~~~",
		"Example:\n\n```js\n``` not a fence close\nAdded a retry option\n```",
	])("keeps a fence open until its own closing marker in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(false);
	});

	it("still reads the text around a code block", () => {
		expect(claimsCompletion("```ts\nconst a = 1;\n```\n\nI've updated the file.")).toBe(true);
	});

	it.each([
		"No changes have been made.",
		"Nothing has been changed yet.",
		"No files have been updated.",
		"The tests have not been updated.",
		"None of the files were changed, and no tests pass yet.",
		"I didn't change anything; the tests haven't passed.",
		"I never added that option.",
		"I cannot verify the tests pass.",
		"I cannot run commands, so I cannot confirm the tests passed.",
		"I cant verify the tests pass.",
	])("does not match the negation %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(false);
	});

	it.each([
		"No problem, I've added the retry option.",
		"Sure, no worries — I fixed it.",
		"I couldn't find a config, so I've created one.",
		"Not sure about CI, but I've updated the tests.",
		"I don't have access to your repo, but I've updated the function.",
		"I won't touch the docs: I have implemented the endpoint.",
		"I can't reproduce it, but I've fixed the parser.",
	])("matches a claim after a negated clause in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(true);
	});

	it.each([
		"I couldn't find a config, so I've created one.",
		"I shouldn't have to, but I've added a fallback.",
		"I won't touch the docs, but I have implemented the endpoint.",
		"I wouldn't worry, I've fixed it.",
	])("does not read a negated modal as a plan in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(true);
	});

	it.each([
		"No changes have been made, but the tests have been updated.",
		"Nothing has been removed, and the parser has been updated.",
	])("checks every claim in the sentence, not only the first, in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(true);
	});

	it("keeps a condition hypothetical across clauses", () => {
		expect(claimsCompletion("If the tests pass, the feature is done.")).toBe(false);
	});

	it.each([
		"Make sure lint and tests pass before merging.",
		"Ensure the types check and the tests pass.",
		"You need to update the mock so the tests pass.",
		"I can update the config so the tests pass.",
		"Make sure the tests pass, then it's all set.",
		"I'll refactor the parser, and then the tests are updated.",
		"Run `pnpm test` to confirm the tests pass.",
		"Run the suite to check that all tests pass.",
		"Re-run CI to verify the tests passed.",
		"Use this to make the tests pass",
		"Run it and see whether the tests pass.",
	])("keeps a plan or instruction hedged across clauses in %j", (reply) => {
		expect(claimsCompletion(reply)).toBe(false);
	});
});

describe("refusesAction", () => {
	it.each([
		"I can't create the README.md file.",
		"I can’t edit src/app.ts.",
		"I cannot do that. I cannot create files or modify the file system.",
		"I'm unable to run the tests.",
		"I am not able to delete old-notes.txt.",
		"Sorry, I can't rename the component for you.",
		"I don't have access to your files.",
		"Here is the content:\n\n```md\n# App\n```\n\nI can't save it to package.json, though.",
		"I can't directly create the README.md file.",
		"I cannot access or modify your files.",
		"I don't have the ability to create files.",
		"I don't have direct access to your file system.",
	])("matches %j", (reply) => {
		expect(refusesAction(reply)).toBe(true);
	});

	it.each([
		"Python is a programming language.",
		"You can create the file with `echo`.",
		"Should I create the README.md file?",
		"I can't recommend one library without more context.",
		"I've created the README.md file.",
		"I have no idea which file you mean.",
		"I can't wait to run the tests.",
		"I'm unable to decide which file to open, but I can edit either one.",
		"I don't have a preference, so you can create the file either way.",
		"",
	])("does not match %j", (reply) => {
		expect(refusesAction(reply)).toBe(false);
	});
});

describe("isActionRefusal", () => {
	it("flags a settled turn whose last reply refuses an action without doing work", () => {
		expect(isActionRefusal([text("I can't create the README.md file.")], COMPLETE)).toBe(true);
	});

	it("does not flag a refusal after work, or a turn that has not settled", () => {
		const refusal = text("I can't run the tests.");
		expect(isActionRefusal([tool("edit"), refusal], COMPLETE)).toBe(false);
		expect(isActionRefusal([refusal], { type: "running" })).toBe(false);
		expect(isActionRefusal([refusal], undefined)).toBe(false);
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
