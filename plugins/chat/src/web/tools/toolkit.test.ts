import { describe, expect, it } from "vitest";

import type { Contribution, QualifiedId } from "@kilo-desktop/kernel";

import {
	McpApp,
	ToolRenderer,
	type ToolCallProps,
	type ToolRendererImplementation,
} from "../../contracts";
import { isStandaloneToolCallPart, setStandaloneToolCalls } from "./standalone-tool-calls";
import {
	formatToolDisplayName,
	getMcpServerFromToolName,
	getMcpToolLocalName,
	getToolCategory,
	setContributedToolCategories,
} from "./tool-categories";
import { buildToolkit, hostableMcpApps, toolNameOf } from "./toolkit";

const NOTHING = { component: () => null };

function renderer(
	key: QualifiedId,
	metadata: {
		tools?: string[];
		mcpTools?: string[];
		standalone?: boolean;
		inline?: boolean;
		category?: "terminal";
	},
	implementation: ToolRendererImplementation = NOTHING,
): Contribution<typeof ToolRenderer> {
	return {
		key,
		pointId: ToolRenderer.id,
		pluginId: key.slice(0, key.indexOf("/")),
		id: key.slice(key.indexOf("/") + 1),
		priority: 0,
		metadata: { tools: [], mcpTools: [], standalone: false, inline: false, ...metadata },
		implementation,
		implementedRemotely: false,
		source: "manifest",
	};
}

describe("toolNameOf", () => {
	it("names a desktop tool's contribution key by its wire name, and Kilo's tools as they are", () => {
		expect(toolNameOf("kilo.terminal/open_terminal")).toBe("desktop_terminal_open_terminal");
		expect(toolNameOf("kilo.chat/html_render")).toBe("desktop_chat_html_render");
		expect(toolNameOf("bash")).toBe("bash");
	});
});

describe("buildToolkit", () => {
	it("renders desktop tools under the names Kilo calls them by", () => {
		const { toolkit, categories } = buildToolkit([
			renderer("kilo.terminal/terminal", {
				tools: ["kilo.terminal/open_terminal"],
				category: "terminal",
			}),
			renderer("kilo.chat/bash", { tools: ["bash"] }),
		]);

		expect(Object.keys(toolkit).sort()).toEqual(["bash", "desktop_terminal_open_terminal"]);
		expect(categories.get("desktop_terminal_open_terminal")).toBe("terminal");
		expect(categories.has("bash")).toBe(false);
	});

	it("shows standalone tools outside activity groups, as their first renderer says", () => {
		const { toolkit } = buildToolkit([
			renderer("kilo.chat/plan-exit", { tools: ["plan_exit"], standalone: true }),
			renderer("kilo.other/plan-exit", { tools: ["plan_exit"] }),
		]);

		expect(toolkit.plan_exit).toMatchObject({ type: "backend", display: "standalone" });
	});

	it("asks the tool's first renderer which of its calls stand alone", () => {
		const failed = (call: ToolCallProps) => call.isError === true;
		const { toolkit, standaloneCalls } = buildToolkit([
			renderer(
				"kilo.other/install",
				{ tools: ["kilo.other/install"] },
				{
					...NOTHING,
					isStandalone: failed,
				},
			),
			renderer(
				"kilo.third/install",
				{ tools: ["kilo.other/install"] },
				{
					...NOTHING,
					isStandalone: () => true,
				},
			),
			renderer("kilo.chat/bash", { tools: ["bash"] }),
		]);

		expect(toolkit.desktop_other_install).not.toHaveProperty("display");
		expect([...standaloneCalls.keys()]).toEqual(["desktop_other_install"]);
		const isStandalone = standaloneCalls.get("desktop_other_install")!;
		const call: ToolCallProps = {
			toolCallId: "call-1",
			toolName: "desktop_other_install",
			args: {},
			argsText: "{}",
			status: { type: "complete" },
		};
		expect(isStandalone(call)).toBe(false);
		expect(isStandalone({ ...call, isError: true })).toBe(true);
	});

	it("leaves out contributions bound in another process", () => {
		const { implementation: _bound, ...remote } = renderer("kilo.other/x", { tools: ["x"] });

		expect(buildToolkit([{ ...remote, implementedRemotely: true }]).toolkit).toEqual({});
	});

	it("collects mcpTools renderers, categories and standalone rules by local MCP tool name", () => {
		const onlyErrors = (call: ToolCallProps) => call.isError === true;
		const built = buildToolkit([
			renderer(
				"kilo.pages/pages-tools",
				{ mcpTools: ["read_page", "edit_page"], category: "terminal" },
				{ ...NOTHING, isStandalone: onlyErrors },
			),
			renderer("kilo.pages/create-card", { mcpTools: ["create_page"], standalone: true }),
		]);

		expect([...built.mcpToolRenderers.keys()].sort()).toEqual([
			"create_page",
			"edit_page",
			"read_page",
		]);
		expect(built.mcpCategories.get("read_page")).toBe("terminal");
		expect(built.mcpCategories.get("create_page")).toBeUndefined();
		const call: ToolCallProps = {
			toolCallId: "call-1",
			toolName: "pages_read_page",
			args: {},
			argsText: "{}",
			status: { type: "complete" },
		};
		expect(built.mcpStandaloneCalls.get("read_page")?.(call)).toBe(false);
		expect(built.mcpStandaloneCalls.get("read_page")?.({ ...call, isError: true })).toBe(true);
		expect(built.mcpStandaloneCalls.get("create_page")?.(call)).toBe(true);
	});

	it("records inline tool predicates for static inline and per-call isInline", () => {
		const onlyPages = (call: ToolCallProps) => call.toolName.startsWith("pages_");
		const built = buildToolkit([
			renderer(
				"kilo.pages/pages-tools",
				{ mcpTools: ["read_page", "edit_page"] },
				{ ...NOTHING, isInline: onlyPages },
			),
			renderer("kilo.other/custom", { tools: ["kilo.other/ping"], inline: true }),
			renderer("kilo.other/folded", { mcpTools: ["search_docs"] }),
		]);

		const pagesCall: ToolCallProps = {
			toolCallId: "call-1",
			toolName: "pages_read_page",
			args: {},
			argsText: "{}",
			status: { type: "complete" },
		};
		const notionCall: ToolCallProps = { ...pagesCall, toolName: "notion_read_page" };
		expect(built.inlineCalls.get("desktop_other_ping")?.(pagesCall)).toBe(true);
		expect(built.mcpInlineCalls.get("read_page")?.(pagesCall)).toBe(true);
		expect(built.mcpInlineCalls.get("read_page")?.(notionCall)).toBe(false);
		expect(built.mcpInlineCalls.get("search_docs")).toBeUndefined();
	});
});

describe("ToolRenderer metadata schema", () => {
	it("requires at least one entry in tools or mcpTools", () => {
		expect(ToolRenderer.metadata.safeParse({ tools: ["bash"] }).success).toBe(true);
		expect(ToolRenderer.metadata.safeParse({ mcpTools: ["read_page"] }).success).toBe(true);
		expect(ToolRenderer.metadata.safeParse({}).success).toBe(false);
		expect(ToolRenderer.metadata.safeParse({ tools: [], mcpTools: [] }).success).toBe(false);
	});
});

describe("MCP tool precedence and category display names", () => {
	it("keeps MCP server and local-name resolution working when an mcpTools renderer sets a category", () => {
		setContributedToolCategories(new Map(), new Map([["read_page", "reading"]]));
		try {
			expect(getToolCategory("pages_read_page")).toBe("reading");
			expect(getMcpServerFromToolName("pages_read_page")).toBe("pages");
			expect(getMcpToolLocalName("pages_read_page")).toBe("read_page");
			expect(formatToolDisplayName("pages_read_page")).toBe("Read page");
		} finally {
			setContributedToolCategories(new Map(), new Map());
		}
	});

	it("prevents an exact tools renderer from inheriting an mcpTools standalone predicate", () => {
		setStandaloneToolCalls(
			new Map(),
			new Map([["read_page", () => true]]),
			new Set(["pages_read_page"]),
		);
		try {
			expect(
				isStandaloneToolCallPart({
					type: "tool-call",
					toolCallId: "c1",
					toolName: "pages_read_page",
					args: {},
					argsText: "{}",
					status: { type: "complete" },
				}),
			).toBe(false);
			expect(
				isStandaloneToolCallPart({
					type: "tool-call",
					toolCallId: "c2",
					toolName: "pagesdev_read_page",
					args: {},
					argsText: "{}",
					status: { type: "complete" },
				}),
			).toBe(true);
		} finally {
			setStandaloneToolCalls(new Map(), new Map(), new Set());
		}
	});
});

describe("hostableMcpApps", () => {
	it("keys widgets by wire name, the first contribution for a tool winning", () => {
		const app = (key: QualifiedId, resourceUri: string): Contribution<typeof McpApp> => ({
			key,
			pointId: McpApp.id,
			pluginId: "kilo.notebooks",
			id: key.slice(key.indexOf("/") + 1),
			priority: 0,
			metadata: { tools: ["kilo.notebooks/show_chart"], resourceUri, serverId: "desktop" },
			implementedRemotely: false,
			source: "manifest",
		});

		const apps = hostableMcpApps([
			app("kilo.notebooks/chart", "ui://chart"),
			app("kilo.notebooks/other", "ui://other"),
		]);

		expect([...apps.keys()]).toEqual(["desktop_notebooks_show_chart"]);
		expect(apps.get("desktop_notebooks_show_chart")?.resourceUri).toBe("ui://chart");
	});
});
