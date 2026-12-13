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

	it("resolves the page title on edit_page from an earlier read_page in the same window", async () => {
		const readUrl = "https://draft.quill.pub/p/page-2/Release-Plan";
		const editUrl = "https://draft.quill.pub/p/page-2";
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
		]);

		const rows = page.getByTestId("pages-tool-call");
		await expect.element(rows.nth(1)).toMatchTextContent(/Edited/);
		await expect.element(rows.nth(1)).toMatchTextContent(/Release Plan/);
		await expect.element(rows.nth(1)).toMatchTextContent(/2 edits/);

		await rows.nth(1).getByTestId("pages-tool-call-open-link").click();
		await expect.poll(() => openExternal).toHaveBeenCalledWith(readUrl);
	});

	it("renders calls from alternate MCP server aliases like pagesdev", async () => {
		const url = "https://pages-dev.kiloapps.io/p/page-3/Triage";
		const { openExternal } = await renderPagesCalls([
			{
				toolCallId: "call-create",
				toolName: "pagesdev_create_page",
				args: { title: "Triage", nonce: "n-1" },
				argsText: "{}",
				result: JSON.stringify({ page_id: "page-3", title: "Triage", url }),
				status: { type: "complete" },
			},
		]);

		await expect.element(page.getByTestId("pages-tool-call")).toMatchTextContent(/Created/);
		await page.getByTestId("pages-tool-call-open-link").click();
		await expect.poll(() => openExternal).toHaveBeenCalledWith(url);
	});

	it("falls back to Original when a same-named MCP tool is not a Pages payload", async () => {
		await renderPagesCalls([
			{
				toolCallId: "call-other",
				toolName: "notion_read_page",
				args: { id: "block-1" },
				argsText: "{}",
				result: JSON.stringify({ object: "block", text: "unrelated" }),
				status: { type: "complete" },
			},
		]);

		await expect
			.element(page.getByTestId("chat-default-row"))
			.toHaveTextContent("notion_read_page");
		await expect.element(page.getByTestId("pages-tool-call")).not.toBeInTheDocument();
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

	it("renders running, error, cancelled, project, and collection call states", async () => {
		await renderPagesCalls([
			{
				toolCallId: "call-running",
				toolName: "pages_read_page",
				args: { page_id: "page-5" },
				argsText: "{}",
				status: { type: "running" },
			},
			{
				toolCallId: "call-error",
				toolName: "pages_edit_page",
				args: { page_id: "page-5" },
				argsText: "{}",
				isError: true,
				status: { type: "incomplete", reason: "error" },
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
		await expect.element(rows.nth(1)).toHaveTextContent("Edited");
		await expect.element(rows.nth(2)).toHaveTextContent("Trashed");
		await expect.element(rows.nth(3)).toMatchTextContent(/Updated project/);
		await expect.element(rows.nth(3)).toMatchTextContent(/Open/);
		await expect.element(rows.nth(4)).toMatchTextContent(/Listed pages/);
		await expect.element(rows.nth(4)).toMatchTextContent(/0 pages/);
	});
});
