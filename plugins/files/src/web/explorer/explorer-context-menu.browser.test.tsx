import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { FILE_OBJECT_TYPE } from "../../contracts/panes.js";
import {
	bootFilesHost,
	filesPane,
	openedFilePane,
	PaneHost,
	WORK_SESSION_ID,
	type FilesHostOptions,
} from "../../test/files-host.js";
import type { DocumentMethods } from "../documents.js";

const documents = (overrides: Partial<DocumentMethods> = {}): Partial<DocumentMethods> => ({
	list: async () => ({ paths: ["src/", "src/index.ts", "README.md"], truncated: false }),
	gitStatus: async () => null,
	listExternalEditors: async () => ({ editors: ["vscode", "cursor"] }),
	openExternalEditor: async () => ({ opened: true }),
	rename: async ({ relativePath, newName }) => ({
		relativePath: [...relativePath.split("/").slice(0, -1), newName].join("/"),
	}),
	trash: async () => ({ trashed: true }),
	...overrides,
});

async function renderExplorer(
	overrides: Partial<DocumentMethods> = {},
	options: Omit<FilesHostOptions, "documents"> = {},
) {
	const host = await bootFilesHost({
		...options,
		documents: documents(overrides),
		panes: [filesPane("explorer"), ...(options.panes ?? [])],
		activePaneId: "explorer",
	});
	host.render(
		<div style={{ height: 600, width: 400, display: "flex" }}>
			<PaneHost host={host} paneId="explorer" />
		</div>,
	);
	return host;
}

function treeItem(path: string): HTMLElement | null {
	return (
		document
			.querySelector('[data-qa-id="files-tree"]')
			?.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`) ?? null
	);
}

function renameInput(): HTMLInputElement | null {
	return (
		document.querySelector('[data-qa-id="files-tree"]')?.shadowRoot?.querySelector("input") ?? null
	);
}

async function rightClick(path: string): Promise<void> {
	await vi.waitFor(() => expect(treeItem(path)).not.toBeNull());
	const row = treeItem(path)!;
	const { left, top } = row.getBoundingClientRect();
	row.dispatchEvent(
		new MouseEvent("contextmenu", {
			bubbles: true,
			composed: true,
			cancelable: true,
			button: 2,
			clientX: left + 10,
			clientY: top + 5,
		}),
	);
	await expect.element(page.getByTestId("files-context-menu")).toBeVisible();
}

const menuItem = (id: string) => page.getByTestId(`files-context-menu-${id}`);

function shownItems(): string[] {
	return [
		...document.querySelectorAll<HTMLElement>(
			'[data-qa-id="files-context-menu"] [data-qa-id^="files-context-menu-"], [data-qa-id="files-context-menu"] [role="separator"]',
		),
	].map((element) =>
		element.getAttribute("role") === "separator"
			? "---"
			: element.getAttribute("data-qa-id")!.replace("files-context-menu-", ""),
	);
}

describe("the explorer's context menu", () => {
	it("offers a file's actions in groups, and opens it from Open", async () => {
		const host = await renderExplorer({}, { insertMention: () => undefined });

		await rightClick("README.md");
		await vi.waitFor(() =>
			expect(shownItems()).toEqual([
				"open",
				"open-with",
				"---",
				"add-to-chat",
				"---",
				"rename",
				"delete",
			]),
		);
		await menuItem("open").click();

		await vi.waitFor(() =>
			expect(host.openedObjects).toEqual([
				{
					workSessionId: WORK_SESSION_ID,
					ref: { type: FILE_OBJECT_TYPE, id: "/workspace/README.md" },
				},
			]),
		);
		await expect.element(page.getByTestId("files-context-menu")).not.toBeInTheDocument();
	});

	it("opens a file or a folder in a chosen editor", async () => {
		const openExternalEditor = vi.fn(async () => ({ opened: true as const }));
		await renderExplorer({ openExternalEditor });

		await rightClick("src/");
		await expect.element(menuItem("open")).toBeVisible();
		await menuItem("open-with").click();
		await expect.element(menuItem("open-with-vscode")).toHaveTextContent("VS Code");
		await menuItem("open-with-cursor").click();

		await vi.waitFor(() =>
			expect(openExternalEditor).toHaveBeenCalledWith({
				workspaceDirectory: "/workspace",
				relativePath: "src",
				editor: "cursor",
			}),
		);
	});

	it("adds a file or a folder to the work session's chat as a mention", async () => {
		const insertMention = vi.fn();
		await renderExplorer({}, { insertMention });

		await rightClick("README.md");
		await menuItem("add-to-chat").click();
		await rightClick("src/");
		await menuItem("add-to-chat").click();

		await vi.waitFor(() =>
			expect(insertMention.mock.calls.map(([input]) => input)).toEqual([
				{
					workSessionId: WORK_SESSION_ID,
					source: "kilo.files/files",
					id: "README.md",
					label: "README.md",
				},
				{ workSessionId: WORK_SESSION_ID, source: "kilo.files/files", id: "src/", label: "src" },
			]),
		);
	});

	it("toggles a folder from Open", async () => {
		await renderExplorer();

		await rightClick("src/");
		await menuItem("open").click();

		await vi.waitFor(() => expect(treeItem("src/index.ts")).not.toBeNull());
	});

	it("renames inline, moving the tab that shows the file, without opening it", async () => {
		const rename = vi.fn(documents().rename!);
		const host = await renderExplorer(
			{ rename },
			{ panes: [openedFilePane("readme", "/workspace/README.md")] },
		);

		await rightClick("README.md");
		await menuItem("rename").click();
		await vi.waitFor(() => expect(renameInput()).not.toBeNull());
		await userEvent.fill(page.elementLocator(renameInput()!), "GUIDE.md");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() =>
			expect(rename).toHaveBeenCalledWith({
				workspaceDirectory: "/workspace",
				relativePath: "README.md",
				newName: "GUIDE.md",
			}),
		);
		await vi.waitFor(() =>
			expect(host.pane("readme")).toMatchObject({
				title: "GUIDE.md",
				object: { type: FILE_OBJECT_TYPE, id: "/workspace/GUIDE.md" },
			}),
		);
		expect(host.openedObjects).toEqual([]);
	});

	it("puts the name back when the rename fails", async () => {
		await renderExplorer({
			rename: async () => {
				throw new Error("Name taken");
			},
		});

		await rightClick("README.md");
		await menuItem("rename").click();
		await vi.waitFor(() => expect(renameInput()).not.toBeNull());
		await userEvent.fill(page.elementLocator(renameInput()!), "GUIDE.md");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => expect(treeItem("README.md")).not.toBeNull());
		expect(treeItem("GUIDE.md")).toBeNull();
	});

	it("moves an entry to the trash only once the person confirms", async () => {
		const trash = vi.fn(async () => ({ trashed: true as const }));
		await renderExplorer({ trash });

		await rightClick("src/");
		await menuItem("delete").click();
		await vi.waitFor(() =>
			expect(document.querySelector('[data-qa-id="files-delete-dialog"]')?.textContent).toContain(
				"Delete folder “src”?",
			),
		);
		await page.getByTestId("files-delete-cancel").click();
		await expect.element(page.getByTestId("files-delete-dialog")).not.toBeInTheDocument();
		expect(trash).not.toHaveBeenCalled();

		await rightClick("README.md");
		await menuItem("delete").click();
		await page.getByTestId("files-delete-confirm").click();

		await vi.waitFor(() =>
			expect(trash).toHaveBeenCalledWith({
				workspaceDirectory: "/workspace",
				relativePath: "README.md",
			}),
		);
	});
});
