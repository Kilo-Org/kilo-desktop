import { describe, expect, it } from "vitest";

import {
	DESKTOP_CONTEXT_END,
	DESKTOP_CONTEXT_START,
	HTML_RENDER_SYSTEM_PROMPT,
	VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
} from "../../contracts";
import { chatSystemPrompt, sessionFolders, workspaceSystemPrompt } from "./system-prompt";

const FOLDERS = [
	{ path: "/projects/app", isPrimary: true },
	{ path: "/projects/lib", isPrimary: false },
];

describe("chat system prompts", () => {
	it("lists the workspace folders, the primary first", () => {
		const prompt = workspaceSystemPrompt(FOLDERS)!;
		expect(prompt).toContain('Primary folder (default working directory): "/projects/app"');
		expect(prompt).toContain('Additional workspace folder: "/projects/lib"');
	});

	it("has no workspace context without a primary folder", () => {
		expect(workspaceSystemPrompt([])).toBeUndefined();
		expect(chatSystemPrompt([], [" "])).toBe(
			[
				DESKTOP_CONTEXT_START,
				HTML_RENDER_SYSTEM_PROMPT,
				VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
				DESKTOP_CONTEXT_END,
			].join("\n\n"),
		);
	});

	it("joins the context, when to show visuals, verifying before claiming and session instructions", () => {
		expect(chatSystemPrompt([], ["One", "Two"])).toBe(
			[
				DESKTOP_CONTEXT_START,
				HTML_RENDER_SYSTEM_PROMPT,
				VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
				"One",
				"Two",
				DESKTOP_CONTEXT_END,
			].join("\n\n"),
		);
		expect(chatSystemPrompt(FOLDERS, [])).toContain("desktop_chat_html_render");
	});

	it("wraps everything in the Desktop context lines, session instructions last", () => {
		const parts = chatSystemPrompt(FOLDERS, ["Session"]).split("\n\n");
		expect(parts[0]).toBe(DESKTOP_CONTEXT_START);
		expect(parts[1]).toContain("Workspace context");
		expect(parts[2]).toBe(HTML_RENDER_SYSTEM_PROMPT);
		expect(parts[3]).toBe(VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT);
		expect(parts[4]).toBe("Session");
		expect(parts.at(-1)).toBe(DESKTOP_CONTEXT_END);
	});

	it("asks the agent to read the README before saying a tool is missing, and to claim only work it did", () => {
		expect(VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT).toMatch(/read the project's README/);
		expect(VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT).toMatch(/Never say work is done or tests pass/);
	});

	it("puts a worktree in place of the primary folder", () => {
		expect(sessionFolders(FOLDERS, "/wt")).toEqual([
			{ path: "/wt", isPrimary: true },
			{ path: "/projects/lib", isPrimary: false },
		]);
		expect(sessionFolders(FOLDERS, null)).toEqual(FOLDERS);
	});
});
