import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { Workspace, WorkspaceMcpServer } from "@kilo-desktop/plugin-work-sessions/contracts";

import type { MarketplaceSnapshot, WorkspaceTool } from "../contracts/schemas";
import { bootMarketplaceHost } from "../test/marketplace-host";
import { WorkspaceTools } from "./WorkspaceTools";

const WORKSPACE: Workspace = {
	id: "w-app",
	name: "agentic-desktop",
	folders: [{ id: "f1", path: "/projects/app", isPrimary: true, position: 0 }],
	createdAt: 1,
	updatedAt: 1,
};

const tool = (
	patch: Partial<WorkspaceTool> & Pick<WorkspaceTool, "type" | "id">,
): WorkspaceTool => ({
	name: patch.id,
	description: "",
	origin: "app",
	removable: false,
	...patch,
});

const SNAPSHOT: MarketplaceSnapshot = {
	items: [
		{
			type: "mcp",
			id: "linear",
			name: "Linear",
			description: "Issues",
			category: "productivity",
			url: "https://example.com/linear",
			content: '{"type":"remote","url":"https://example.com/mcp"}',
		},
	],
	targets: [{ id: "w-app", name: "agentic-desktop", directory: "/projects/app" }],
	installed: [],
	included: [],
	mcpStatuses: {},
	mcpInstallationStatuses: {},
	errors: [],
	stale: false,
	fetchedAt: 1,
};

async function renderTools(
	tools: WorkspaceTool[],
	options: { switches?: WorkspaceMcpServer[] } = {},
) {
	let current = tools;
	let servers = options.switches ?? [];
	const setMcpEnabled = vi.fn((name: string, enabled: boolean) => {
		servers = enabled
			? servers.filter((server) => server.name !== name)
			: [
					...servers.filter((server) => server.name !== name),
					{ name, enabled: false, defined: false },
				];
		return servers;
	});
	const remove = vi.fn(async (input: { item: { id: string } }) => {
		current = current.filter((entry) => entry.id !== input.item.id);
		return { ok: true as const };
	});
	const workspaceTools = vi.fn(async () => ({ tools: current }));
	const host = await bootMarketplaceHost({
		handlers: {
			list: async () => SNAPSHOT,
			refresh: async () => SNAPSHOT,
			install: async () => ({ ok: true as const }),
			remove,
			authenticateMcp: async () => ({ ok: true as const }),
			checkCommands: async () => ({ missing: [] }),
			reconnectMcp: async ({ id }) => ({
				ok: true as const,
				id,
				status: { status: "connected" as const },
			}),
			workspaceTools,
		},
		mcpSwitches: { servers, set: setMcpEnabled },
	});
	host.render(<WorkspaceTools workspace={WORKSPACE} />);
	await screen.findByRole("heading", { name: "Tools" });
	return { setMcpEnabled, remove, workspaceTools };
}

describe("a workspace's Tools page", () => {
	it("groups the workspace's tools and says where each comes from", async () => {
		await renderTools([
			tool({ type: "mcp", id: "github", name: "GitHub" }),
			tool({
				type: "mcp",
				id: "playwright",
				name: "Playwright",
				origin: "workspace",
				removable: true,
			}),
			tool({
				type: "skill",
				id: "write-plugin",
				origin: "workspace",
				detail: ".agents/skills/write-plugin",
			}),
			tool({ type: "command", id: "review-pr", name: "/review-pr", description: "Reviews the PR" }),
		]);

		const mcps = await screen.findByRole("region", { name: "MCP servers" });
		expect(
			within(within(mcps).getByRole("group", { name: "GitHub" })).getByText("From App library"),
		).toBeTruthy();
		expect(
			within(within(mcps).getByRole("group", { name: "Playwright" })).getByText("Workspace only"),
		).toBeTruthy();
		const skills = screen.getByRole("region", { name: "Skills" });
		expect(within(skills).getByText(".agents/skills/write-plugin")).toBeTruthy();
		const commands = screen.getByRole("region", { name: "Commands" });
		expect(within(commands).queryByRole("switch")).toBeNull();
		expect(screen.queryByText(/Plugins/)).toBeNull();
	});

	it("turns an App library MCP off for this workspace only", async () => {
		const { setMcpEnabled } = await renderTools([
			tool({ type: "mcp", id: "paper", name: "Paper" }),
		]);

		const toggle = await screen.findByRole("switch", { name: "Paper in this workspace" });
		await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
		fireEvent.click(toggle);

		await waitFor(() => expect(setMcpEnabled).toHaveBeenCalledWith("paper", false));
		const row = screen.getByRole("group", { name: "Paper" });
		await waitFor(() => expect(within(row).getByText("Overridden")).toBeTruthy());
		expect(within(row).getByText("Off in this workspace only")).toBeTruthy();
	});

	it("removes a tool installed into this workspace", async () => {
		const { remove } = await renderTools([
			tool({
				type: "mcp",
				id: "playwright",
				name: "Playwright",
				origin: "workspace",
				removable: true,
			}),
			tool({ type: "mcp", id: "github", name: "GitHub" }),
		]);

		expect(screen.queryByRole("button", { name: "Remove GitHub from this workspace" })).toBeNull();
		fireEvent.click(
			await screen.findByRole("button", { name: "Remove Playwright from this workspace" }),
		);

		await waitFor(() =>
			expect(remove).toHaveBeenCalledWith(
				expect.objectContaining({
					item: { type: "mcp", id: "playwright" },
					scope: "workspace",
					workspaceId: "w-app",
				}),
			),
		);
		await waitFor(() => expect(screen.queryByRole("group", { name: "Playwright" })).toBeNull());
	});

	it("filters by type and search", async () => {
		await renderTools([
			tool({ type: "mcp", id: "github", name: "GitHub" }),
			tool({ type: "skill", id: "impeccable" }),
		]);
		await screen.findByRole("group", { name: "GitHub" });

		fireEvent.click(screen.getByRole("button", { name: /Skills/ }));
		await waitFor(() => expect(screen.queryByRole("group", { name: "GitHub" })).toBeNull());
		fireEvent.click(screen.getByRole("button", { name: /^All/ }));
		fireEvent.change(screen.getByRole("searchbox", { name: "Search tools in agentic-desktop" }), {
			target: { value: "git" },
		});
		await waitFor(() => expect(screen.queryByRole("group", { name: "impeccable" })).toBeNull());
		expect(screen.getByRole("group", { name: "GitHub" })).toBeTruthy();
	});

	it("adds MCPs and skills from the Kilo Marketplace", async () => {
		await renderTools([]);
		expect(
			await screen.findByText("No tools yet. Add one from the Kilo Marketplace."),
		).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Add to workspace" }));

		const catalog = page.getByTestId("marketplace-catalog-dialog");
		await expect.element(catalog.getByText("Linear")).toBeVisible();
		await expect.element(catalog.getByTestId("marketplace-type-mcp")).toBeVisible();
		await expect.element(catalog.getByTestId("marketplace-type-agent")).not.toBeInTheDocument();
	});
});
