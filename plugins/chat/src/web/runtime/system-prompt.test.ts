import { describe, expect, it } from "vitest";

import { HTML_RENDER_SYSTEM_PROMPT, VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT } from "../../contracts";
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
			`${HTML_RENDER_SYSTEM_PROMPT}\n\n${VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT}`,
		);
	});

	it("joins the context, when to show visuals, verifying before claiming and session instructions", () => {
		expect(chatSystemPrompt([], ["One", "Two"])).toBe(
			`${HTML_RENDER_SYSTEM_PROMPT}\n\n${VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT}\n\nOne\n\nTwo`,
		);
		const prompt = chatSystemPrompt(FOLDERS, ["One"]);
		expect(prompt.indexOf("Workspace context")).toBe(0);
		expect(prompt.indexOf(HTML_RENDER_SYSTEM_PROMPT)).toBeGreaterThan(0);
		expect(prompt.indexOf(VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT)).toBeGreaterThan(
			prompt.indexOf(HTML_RENDER_SYSTEM_PROMPT),
		);
		expect(prompt.endsWith(`${VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT}\n\nOne`)).toBe(true);
		expect(chatSystemPrompt(FOLDERS, [])).toContain("desktop_chat_html_render");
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
