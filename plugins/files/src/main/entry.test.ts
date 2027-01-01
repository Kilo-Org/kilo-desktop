import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Tool } from "@kilo-desktop/plugin-core/contracts";

import { FILE_ENTITY, FILES_PANE_KIND } from "../contracts/panes";
import { bootFilesMain, recordingLogger, stopFilesMains, workSession } from "./test-boot";

afterEach(stopFilesMains);

const boot = bootFilesMain;

describe("open-files.open", () => {
	it("opens a file for any caller, by its session, at a line", async () => {
		const { openFiles, panes, workspace } = await boot();

		await expect(
			openFiles.methods.open({ workSessionId: "s1", path: "src/a.ts", line: 3 }),
		).resolves.toEqual({
			paneId: "pane_1",
			workspaceDirectory: workspace,
			relativePath: "src/a.ts",
		});
		expect(panes()[0]?.metadata).toMatchObject({ line: "3" });
	});

	it("says why it can't open a path, opening nothing", async () => {
		const { openFiles, opened } = await boot();
		const open = (path: string, workSessionId = "s1") =>
			openFiles.methods.open({ workSessionId, path });

		await expect(open("../secret.txt")).rejects.toMatchObject({
			code: "VALIDATION",
			message: expect.stringContaining("is outside"),
		});
		await expect(open("missing.ts")).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(open("hello.txt", "gone")).rejects.toThrow("no workspace folders");
		expect(opened).toEqual([]);
	});
});

describe("the open agent tool", () => {
	it("is offered to Kilo chats only, as Open file", async () => {
		const { tool } = await boot();

		expect(tool?.metadata).toMatchObject({ title: "Open file", external: false });
	});

	it("opens a file of the calling work session through the openers, at a line and column", async () => {
		const { callTool, opened, panes, workspace } = await boot();

		const result = await callTool({ path: "src/a.ts", line: 3, column: 2 });

		expect(opened).toEqual([
			{
				workSessionId: "s1",
				ref: { type: FILE_ENTITY, id: path.join(workspace, "src", "a.ts") },
			},
		]);
		expect(result).toEqual({
			workSessionId: "s1",
			paneId: "pane_1",
			workspaceDirectory: workspace,
			relativePath: "src/a.ts",
			line: 3,
			column: 2,
		});
		await vi.waitFor(() =>
			expect(panes()[0]).toMatchObject({
				title: "a.ts",
				iconKey: "a.ts",
				object: { type: FILE_ENTITY, id: path.join(workspace, "src", "a.ts") },
				metadata: { line: "3", column: "2", revealRequest: expect.any(String) },
			}),
		);
	});

	it("reveals a new line in a pane already showing the file, dropping the old column", async () => {
		const { callTool, panes } = await boot();
		await callTool({ path: "src/a.ts", line: 3, column: 2 });
		const first = panes()[0]!.metadata["revealRequest"];

		await expect(callTool({ path: "src/a.ts", line: 9 })).resolves.toMatchObject({
			paneId: "pane_1",
			line: 9,
		});
		expect(panes()).toHaveLength(1);
		expect(panes()[0]!.metadata).toEqual({ line: "9", revealRequest: expect.any(String) });
		expect(panes()[0]!.metadata["revealRequest"]).not.toBe(first);

		await expect(callTool({ path: "src/a.ts" })).resolves.toEqual(
			expect.not.objectContaining({ line: expect.anything() }),
		);
	});

	it("opens files in any of the work session's folders, and in its isolated copy instead of the primary", async () => {
		const { callTool, docs, workspace } = await boot();
		await expect(callTool({ path: path.join(docs, "guide.md") })).resolves.toMatchObject({
			workspaceDirectory: docs,
			relativePath: "guide.md",
		});

		const worktree = await boot({
			workSessions: [workSession("s1", { branch: "kilo/x", directory: "/elsewhere/worktree" })],
		});
		await expect(worktree.callTool({ path: path.join(workspace, "hello.txt") })).rejects.toThrow(
			"is outside this chat's workspace folders: /elsewhere/worktree",
		);
	});

	it("refuses paths outside the folders, folders, and missing files", async () => {
		const { callTool, root, workspace } = await boot();

		await expect(callTool({ path: path.join(root, "secret.txt") })).rejects.toThrow(
			"is outside this chat's workspace folders",
		);
		await expect(callTool({ path: "../secret.txt" })).rejects.toThrow("is outside");
		await expect(callTool({ path: workspace })).rejects.toThrow("is a folder, not a file.");
		await expect(callTool({ path: "src" })).rejects.toThrow("File not found (or not a file)");
		await expect(callTool({ path: "missing.ts" })).rejects.toThrow("File not found");
	});

	it("needs a calling work session with folders and panes", async () => {
		const { callTool, opened } = await boot({
			workSessions: [workSession("s1"), workSession("loose", { workspaceId: null })],
		});

		await expect(callTool({ path: "hello.txt" }, null)).rejects.toThrow(
			"requires an originating Kilo chat session",
		);
		await expect(callTool({ path: "hello.txt" }, "loose")).rejects.toThrow(
			"This chat has no workspace folders",
		);
		expect(opened).toEqual([]);

		const withoutPanes = await boot({ withoutPanes: true });
		await expect(withoutPanes.callTool({ path: "hello.txt" })).rejects.toThrow(
			"The session's panes are unavailable.",
		);
	});

	it("reports a failed existence check", async () => {
		const { callTool, opened } = await boot({ denyFolders: true });

		await expect(callTool({ path: "hello.txt" })).rejects.toThrow(
			'Could not check whether "hello.txt" exists: Workspace directory is not registered.',
		);
		expect(opened).toEqual([]);
	});
});

describe("file panes other openers create", () => {
	it("are titled with their file's name; other panes are left alone", async () => {
		const { emitOpened, panes, workspace } = await boot();
		const file = path.join(workspace, "hello.txt");

		emitOpened("s1", {
			id: "explorer",
			kind: FILES_PANE_KIND,
			title: "Files",
			metadata: { workspaceDirectory: workspace },
			ordinal: 1,
		});
		emitOpened("s1", {
			id: "page",
			kind: "kilo.browser/browser",
			title: "Browser",
			object: { type: FILE_ENTITY, id: file },
			metadata: {},
			ordinal: 1,
		});
		emitOpened("s1", {
			id: "file",
			kind: FILES_PANE_KIND,
			title: "Files",
			object: { type: FILE_ENTITY, id: file },
			metadata: {},
			ordinal: 2,
		});

		await vi.waitFor(() =>
			expect(panes().find((pane) => pane.id === "file")).toMatchObject({
				title: "hello.txt",
				iconKey: "hello.txt",
			}),
		);
		expect(panes().find((pane) => pane.id === "explorer")?.title).toBe("Files");
		expect(panes().find((pane) => pane.id === "page")?.title).toBe("Browser");
	});
});

describe("kilo.files in main without the plugins below it", () => {
	it("activates with no errors or warnings of its own without kilo.work-sessions and kilo.core", async () => {
		const { logger, warnings, errors } = recordingLogger();

		const { kernel, openFiles, externalEditors } = await boot({
			withoutWorkSessions: true,
			withoutCore: true,
			logger,
		});

		expect(kernel.kernelSdk.extensions.list(Tool)).toEqual([]);
		await expect(externalEditors.methods.list(undefined)).resolves.toEqual({
			editors: ["cursor", "vscode"],
		});
		await expect(
			openFiles.methods.open({ workSessionId: "s1", path: "hello.txt" }),
		).rejects.toMatchObject({ code: "UNAVAILABLE" });
		// The kernel reports kilo.files' manifest contributions to absent plugins; the entry says nothing.
		const own = warnings.filter(
			([message]) => !String(message).startsWith("[kilo.files] Contribution"),
		);
		expect(own).toEqual([]);
		expect(errors).toEqual([]);
	});
});
