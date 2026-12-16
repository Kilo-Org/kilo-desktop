import { describe, expect, it, vi } from "vitest";

import {
	DESKTOP_CONTEXT_END,
	DESKTOP_CONTEXT_START,
	HTML_RENDER_SYSTEM_PROMPT,
	VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
} from "../../contracts";
import {
	additionalFolderInstructions,
	chatSystemPrompt,
	MAX_FOLDER_INSTRUCTIONS_CHARS,
	MAX_INSTRUCTION_FILE_CHARS,
	sessionFolders,
	workspaceSystemPrompt,
} from "./system-prompt";
import type { FolderRules } from "./workspace-rules";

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
		expect(chatSystemPrompt([], [" "], [])).toBe(
			[
				DESKTOP_CONTEXT_START,
				HTML_RENDER_SYSTEM_PROMPT,
				VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
				DESKTOP_CONTEXT_END,
			].join("\n\n"),
		);
	});

	it("joins the context, when to show visuals, verifying before claiming and session instructions", () => {
		expect(chatSystemPrompt([], ["One", "Two"], [])).toBe(
			[
				DESKTOP_CONTEXT_START,
				HTML_RENDER_SYSTEM_PROMPT,
				VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT,
				"One",
				"Two",
				DESKTOP_CONTEXT_END,
			].join("\n\n"),
		);
		expect(chatSystemPrompt(FOLDERS, [], [])).toContain("desktop_chat_html_render");
	});

	it("puts additional folders' instructions last, inside the Desktop context lines", () => {
		const prompt = chatSystemPrompt(FOLDERS, ["Session"], ["Instructions from: /lib/AGENTS.md\nX"]);
		const parts = prompt.split("\n\n");
		expect(parts[0]).toBe(DESKTOP_CONTEXT_START);
		expect(parts[1]).toContain("Workspace context");
		expect(parts[2]).toBe(HTML_RENDER_SYSTEM_PROMPT);
		expect(parts[3]).toBe(VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT);
		expect(parts[4]).toBe("Session");
		expect(parts[5]).toBe("Instructions from: /lib/AGENTS.md\nX");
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

describe("additionalFolderInstructions", () => {
	const file = (path: string, content: string, exists = true) => ({
		name: path.split("/").at(-1)!,
		path,
		exists,
		editable: true,
		content,
	});
	const rulesOf =
		(byFolder: Record<string, ReturnType<typeof file>[]>) =>
		async (directory: string): Promise<FolderRules | undefined> =>
			byFolder[directory]
				? { directory, target: `${directory}/AGENTS.md`, files: byFolder[directory] }
				: undefined;

	it("reads each additional folder's instruction files as Kilo writes them", async () => {
		const read = vi.fn(
			rulesOf({
				"/projects/lib": [file("/projects/lib/AGENTS.md", "Use tabs.")],
				"/projects/docs": [file("/projects/docs/AGENTS.md", "Be terse.")],
			}),
		);

		const blocks = await additionalFolderInstructions(read, [
			...FOLDERS,
			{ path: "/projects/docs", isPrimary: false },
		]);

		expect(blocks).toEqual([
			"Instructions from: /projects/lib/AGENTS.md\nUse tabs.",
			"Instructions from: /projects/docs/AGENTS.md\nBe terse.",
		]);
	});

	it("skips the primary folder, which Kilo already loads", async () => {
		const read = vi.fn(rulesOf({ "/projects/app": [file("/projects/app/AGENTS.md", "No.")] }));

		await expect(additionalFolderInstructions(read, FOLDERS)).resolves.toEqual([]);
		expect(read).not.toHaveBeenCalledWith("/projects/app");
	});

	it("skips files that don't exist and folders whose rules can't be read", async () => {
		const read = async (directory: string): Promise<FolderRules | undefined> => {
			if (directory === "/projects/broken") throw new Error("offline");
			return rulesOf({ "/projects/lib": [file("/projects/lib/AGENTS.md", "", false)] })(directory);
		};

		const blocks = await additionalFolderInstructions(read, [
			...FOLDERS,
			{ path: "/projects/broken", isPrimary: false },
			{ path: "/projects/unknown", isPrimary: false },
		]);

		expect(blocks).toEqual([]);
	});

	it("caps each file and the total, saying what it left out", async () => {
		const big = "a".repeat(MAX_INSTRUCTION_FILE_CHARS + 100);
		const folders = [
			FOLDERS[0]!,
			...["one", "two", "three", "four"].map((name) => ({
				path: `/projects/${name}`,
				isPrimary: false,
			})),
		];
		const read = rulesOf(
			Object.fromEntries(
				folders.slice(1).map((folder) => [folder.path, [file(`${folder.path}/AGENTS.md`, big)]]),
			),
		);

		const blocks = await additionalFolderInstructions(read, folders);
		const total = blocks.join("\n\n").length;

		expect(blocks[0]).toContain("[Truncated: /projects/one/AGENTS.md");
		expect(blocks[0]!.length).toBeLessThan(MAX_INSTRUCTION_FILE_CHARS + 200);
		expect(total).toBeLessThanOrEqual(MAX_FOLDER_INSTRUCTIONS_CHARS + 200);
		expect(blocks.at(-1)).toMatch(/Omitted instructions from: .*\/projects\/four\/AGENTS\.md/);
	});
});
