import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { KernelOs } from "@kilo-desktop/kernel";
import { createPluginHost, type PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import { KernelProvider, RenderContribution } from "@kilo-desktop/kernel/web";
import chatManifest from "@kilo-desktop/plugin-chat/plugin.json";
import {
	CHAT_DEFINITIONS,
	ToolRenderer,
	type ToolCallProps,
	type ToolRendererImplementation,
} from "@kilo-desktop/plugin-chat/contracts";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS } from "@kilo-desktop/plugin-core/contracts";
import shellManifest from "@kilo-desktop/plugin-shell/plugin.json";
import { SHELL_DEFINITIONS } from "@kilo-desktop/plugin-shell/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";
import { WORK_SESSIONS_DEFINITIONS } from "@kilo-desktop/plugin-work-sessions/contracts";

import manifest from "../../plugin.json";
import { PAGES_DEFINITIONS, PAGES_PLUGIN_ID, PAGES_TOOL_RENDERER_ID } from "../contracts";
import { pagesWebEntry } from "./index";
import { pagesToolRenderer } from "./PagesToolCall";
import { clearKnownPages } from "./page-title-cache";

let activeHost: PluginHost | undefined;

afterEach(async () => {
	cleanup();
	clearKnownPages();
	await activeHost?.dispose();
	activeHost = undefined;
});

const chatStack = [
	{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
	{ manifest: shellManifest, definitions: SHELL_DEFINITIONS },
	{ manifest: workSessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS },
	{ manifest: chatManifest, definitions: CHAT_DEFINITIONS },
];

function Original({ toolName }: ToolCallProps) {
	return <p data-qa-id="chat-default-row">{toolName}</p>;
}

async function renderPagesCalls(
	calls: readonly ToolCallProps[],
	options: { provideOs?: boolean } = {},
) {
	const openExternal = vi.fn((_url: string) => true);
	const { provideOs = true } = options;
	const host = await createPluginHost([
		...chatStack,
		{ manifest, definitions: PAGES_DEFINITIONS, web: pagesWebEntry },
	]);
	activeHost = host;
	if (provideOs) {
		host.main.kernelSdk.domainObjects.provide(KernelOs, () => ({
			initialState: {},
			methods: {
				openExternal: ({ url }) => openExternal(url),
				showItemInFolder: () => {},
				showLogs: () => ({ revealed: true }),
				logFilePath: () => "/logs/main.log",
			},
		}));
	}
	const contribution = host.renderer.extensions
		.list(ToolRenderer)
		.find((candidate) => candidate.key === `${PAGES_PLUGIN_ID}/${PAGES_TOOL_RENDERER_ID}`)!;

	render(
		<KernelProvider kernel={host.renderer}>
			<div>
				{calls.map((call) => (
					<RenderContribution
						key={call.toolCallId}
						contribution={contribution}
						props={{ ...call, Original }}
						select={(renderer: ToolRendererImplementation) => renderer.component}
					/>
				))}
			</div>
		</KernelProvider>,
	);
	return { host, openExternal };
}

describe("PagesToolCall", () => {
	it("shows the page title and opens its URL externally via kernel/os on click", async () => {
		const url = "https://draft.quill.pub/p/page-1/Focus-Doc";
		const { openExternal } = await renderPagesCalls([
			{
				toolCallId: "call-read",
				toolName: "pages_read_page",
				args: { page_id: "page-1" },
				argsText: "{}",
				result: JSON.stringify({ page_id: "page-1", title: "Focus Doc", url }),
				status: { type: "complete" },
			},
		]);

		await expect.element(page.getByTestId("pages-tool-call")).toMatchTextContent(/Read/);
		const link = page.getByTestId("pages-tool-call-open-link");
		await expect.element(link).toHaveTextContent("Focus Doc");
		await link.click();

		await expect.poll(() => openExternal).toHaveBeenCalledWith(url);
	});

	it("resolves edit_page title from an earlier read_page on the same server without cross-server leaks", async () => {
		const readUrl = "https://draft.quill.pub/p/page-2/Release-Plan";
		const editUrl = "https://draft.quill.pub/p/page-2";
		const devEditUrl = "https://pages-dev.kiloapps.io/p/page-2";
		const { openExternal } = await renderPagesCalls([
			{
				toolCallId: "call-read",
				toolName: "pages_read_page",
				args: { page_id: "page-2" },
				argsText: "{}",
				result: JSON.stringify({ page_id: "page-2", title: "Release Plan", url: readUrl }),
				status: { type: "complete" },
			},
			{
				toolCallId: "call-edit",
				toolName: "pages_edit_page",
				args: {
					page_id: "page-2",
					operations: [{ op: "insert_markdown" }, { op: "replace_match" }],
				},
				argsText: "{}",
				result: JSON.stringify({ page_id: "page-2", revision: "r4", url: editUrl }),
				status: { type: "complete" },
			},
			{
				toolCallId: "call-dev-edit",
				toolName: "pagesdev_edit_page",
				args: { page_id: "page-2", operations: [{ op: "insert_markdown" }] },
				argsText: "{}",
				result: JSON.stringify({ page_id: "page-2", revision: "r1", url: devEditUrl }),
				status: { type: "complete" },
			},
		]);

		const rows = page.getByTestId("pages-tool-call");
		await expect.element(rows.nth(1)).toMatchTextContent(/Edited/);
		await expect.element(rows.nth(1)).toMatchTextContent(/Release Plan/);
		await expect.element(rows.nth(1)).toMatchTextContent(/2 edits/);

		// Different server alias (`pagesdev`) must not inherit `pages`'s cached title or URL.
		await expect.element(rows.nth(2)).not.toMatchTextContent(/Release Plan/);
		await expect.element(rows.nth(2)).toMatchTextContent(/Page/);

		await rows.nth(1).getByTestId("pages-tool-call-open-link").click();
		await expect.poll(() => openExternal).toHaveBeenCalledWith(readUrl);

		await rows.nth(2).getByTestId("pages-tool-call-open-link").click();
		await expect.poll(() => openExternal).toHaveBeenCalledWith(devEditUrl);
	});

	it("falls back to Original for lookalike non-Pages calls like gitlab and notion", async () => {
		await renderPagesCalls([
			{
				toolCallId: "call-gitlab",
				toolName: "gitlab_list_projects",
				args: {},
				argsText: "{}",
				result: JSON.stringify({ projects: [{ project_id: "123", name: "app" }] }),
				status: { type: "complete" },
			},
			{
				toolCallId: "call-notion",
				toolName: "notion_read_page",
				args: { page_id: "block-1" },
				argsText: "{}",
				result: JSON.stringify({ page_id: "block-1", title: "Notion Notes" }),
				status: { type: "complete" },
			},
		]);

		const fallbacks = page.getByTestId("chat-default-row");
		await expect.element(fallbacks.nth(0)).toHaveTextContent("gitlab_list_projects");
		await expect.element(fallbacks.nth(1)).toHaveTextContent("notion_read_page");
		await expect.element(page.getByTestId("pages-tool-call")).not.toBeInTheDocument();

		expect(
			pagesToolRenderer.isInline?.({
				toolCallId: "call-gitlab",
				toolName: "gitlab_list_projects",
				args: {},
				argsText: "{}",
				result: JSON.stringify({ projects: [{ project_id: "123", name: "app" }] }),
				status: { type: "complete" },
			}),
		).toBe(false);
		expect(
			pagesToolRenderer.isInline?.({
				toolCallId: "call-pages",
				toolName: "pages_read_page",
				args: { page_id: "p-1" },
				argsText: "{}",
				result: JSON.stringify({
					page_id: "p-1",
					title: "Focus",
					url: "https://draft.quill.pub/p/p-1",
				}),
				status: { type: "complete" },
			}),
		).toBe(true);
	});

	it("surfaces and expands error details for a failing pages_edit_page call", async () => {
		await renderPagesCalls([
			{
				toolCallId: "call-fail",
				toolName: "pages_edit_page",
				args: { page_id: "page-5", revision: "r4", operations: [{ op: "replace_match" }] },
				argsText: "{}",
				isError: true,
				result: "revision conflict: expected r4\npage is currently at r6",
				status: { type: "incomplete", reason: "error" },
			},
		]);

		const toggle = page.getByTestId("pages-tool-call-error-toggle");
		await expect.element(toggle).toMatchTextContent(/revision conflict: expected r4/);
		await expect.element(page.getByTestId("pages-tool-call-error-detail")).not.toBeInTheDocument();

		await toggle.click();
		await expect
			.element(page.getByTestId("pages-tool-call-error-detail"))
			.toMatchTextContent(/page is currently at r6/);
	});

	it("renders the title without an open button when kernel/os is unavailable", async () => {
		await renderPagesCalls(
			[
				{
					toolCallId: "call-no-os",
					toolName: "pages_read_page",
					args: { page_id: "page-4" },
					argsText: "{}",
					result: JSON.stringify({
						page_id: "page-4",
						title: "Offline Doc",
						url: "https://draft.quill.pub/p/page-4/Offline-Doc",
					}),
					status: { type: "complete" },
				},
			],
			{ provideOs: false },
		);

		await expect.element(page.getByTestId("pages-tool-call")).toMatchTextContent(/Offline Doc/);
		await expect.element(page.getByTestId("pages-tool-call-open-link")).not.toBeInTheDocument();
	});

	it("renders running, cancelled, project, and collection call states", async () => {
		await renderPagesCalls([
			{
				toolCallId: "call-running",
				toolName: "pages_read_page",
				args: { page_id: "page-5" },
				argsText: "{}",
				status: { type: "running" },
			},
			{
				toolCallId: "call-cancelled",
				toolName: "pages_delete_page",
				args: { page_id: "page-5" },
				argsText: "{}",
				status: { type: "incomplete", reason: "cancelled" },
			},
			{
				toolCallId: "call-project",
				toolName: "pages_manage_project",
				args: { action: "update", project_id: "prj_9" },
				argsText: "{}",
				result: JSON.stringify({
					project_id: "prj_9",
					url: "https://draft.quill.pub/project/prj_9",
				}),
				status: { type: "complete" },
			},
			{
				toolCallId: "call-list",
				toolName: "pages_list_pages",
				args: {},
				argsText: "{}",
				result: JSON.stringify({ pages: [] }),
				status: { type: "complete" },
			},
		]);

		const rows = page.getByTestId("pages-tool-call");
		await expect.element(rows.nth(0)).toHaveTextContent("Reading");
		await expect.element(rows.nth(1)).toHaveTextContent("Trashed");
		await expect.element(rows.nth(2)).toMatchTextContent(/Updated project/);
		await expect.element(rows.nth(2)).toMatchTextContent(/Open/);
		await expect.element(rows.nth(3)).toMatchTextContent(/Listed pages/);
		await expect.element(rows.nth(3)).toMatchTextContent(/0 pages/);
	});
});
