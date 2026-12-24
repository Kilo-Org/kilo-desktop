import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { Workspace } from "@kilo-desktop/plugin-work-sessions/contracts";

import { FakeKiloServer } from "../../test/fake-kilo-server";
import { renderInKernel } from "../../test/kernel-harness";
import { WorkspaceAgentsPage } from "./WorkspaceAgentsPage";

afterEach(() => cleanup());

const WORKSPACE: Workspace = {
	id: "w-app",
	name: "agentic-desktop",
	folders: [{ id: "f1", path: "/projects/app", isPrimary: true, position: 0 }],
	createdAt: 1,
	updatedAt: 1,
};

const LIBRARY = [
	{ name: "code", mode: "primary", native: true, description: "Writes code" },
	{ name: "ask", mode: "primary", native: true },
	{ name: "security-reviewer", mode: "subagent", source: "organization" },
	{ name: "planner", mode: "primary", description: "Plans", prompt: "Plan." },
	{ name: "code-reviewer", mode: "subagent", description: "Reviews", prompt: "Review." },
];

async function renderPage(options: { disabled?: string[] } = {}) {
	await page.viewport(1280, 900);
	const server = new FakeKiloServer();
	server.agents = LIBRARY;
	// Kilo leaves agents a workspace switches off out of its listing there, and adds the repo's own.
	server.agentsByDirectory["/projects/app"] = [
		...LIBRARY.filter((agent) => !(options.disabled ?? []).includes(agent.name)),
		{ name: "plugin-reviewer", mode: "all", description: "Reviews plugins" },
	];
	server.install();
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const host = await renderInKernel(
		<QueryClientProvider client={client}>
			<WorkspaceAgentsPage workspace={WORKSPACE} />
		</QueryClientProvider>,
		{
			core: { server },
			workSessions: {
				workspaceConfig: true,
				workspaces: [WORKSPACE],
				...(options.disabled ? { disabledAgents: options.disabled } : {}),
			},
		},
	);
	await expect.element(page.getByTestId("workspace-agents-global")).toBeVisible();
	return { host, server };
}

const added = () => page.getByTestId("workspace-agents-added");
const global = () => page.getByTestId("workspace-agents-global");

describe("Workspace settings → AI → Agents", () => {
	it("opens global Agents from both the default and the agent menu", async () => {
		const { host } = await renderPage();
		await page.getByRole("button", { name: "Open Global Agents" }).click();
		await global().getByRole("button", { name: "Ask actions" }).click();
		await page.getByRole("menuitem", { name: "Open Global Agents" }).click();
		await vi.waitFor(() => expect(host.shell.calls.openSettings).toHaveBeenCalledTimes(2));
		expect(host.shell.calls.openSettings).toHaveBeenNthCalledWith(1, "kilo.chat/agents");
		expect(host.shell.calls.openSettings).toHaveBeenNthCalledWith(2, "kilo.chat/agents");
	});

	it("lists the library agents this workspace uses, the repo's own, and the global ones", async () => {
		await renderPage({ disabled: ["planner"] });

		await expect.element(added().getByText("Code reviewer")).toBeVisible();
		await expect.element(added().getByText("Plugin reviewer")).toBeVisible();
		await expect.element(added().getByText("Shared with this repo's team")).toBeVisible();
		await expect.element(added().getByText("Planner")).not.toBeInTheDocument();
		await expect
			.element(global().getByRole("group", { name: "Code" }).getByText("Default"))
			.toBeVisible();
		await expect.element(global().getByText("From Anaconda")).toBeVisible();
	});

	it("offers sharing instead of adding when every library agent is already here", async () => {
		const { host, server } = await renderPage();
		server.config = { agent: { planner: { permission: { bash: "deny" } } } };
		await page.getByRole("button", { name: "Share agents" }).click();
		const dialog = page.getByTestId("workspace-add-agents");
		await expect.element(dialog.getByRole("heading", { name: "Share agents" })).toBeVisible();
		await expect.element(dialog.getByRole("switch")).not.toBeInTheDocument();
		const share = dialog.getByRole("button", { name: "Share", exact: true });
		await expect.element(share).toBeDisabled();
		await dialog.getByRole("checkbox", { name: "Planner" }).click();
		await share.click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(server.requests.some(({ path }) => path === "/agent-builder/planner")).toBe(true);
		expect(host.workSessions.calls.setAgentEnabled).not.toHaveBeenCalled();
	});

	it("removes an agent from this workspace and adds one back, sharing it with the repo", async () => {
		const { host, server } = await renderPage({ disabled: ["planner"] });
		const permission = { bash: "deny", edit: { "*": "ask", "private/*": "deny" } };
		server.config = { agent: { planner: { permission, steps: 12 } } };

		await added().getByRole("button", { name: "Code reviewer actions" }).click();
		await page.getByRole("menuitem", { name: "Remove from workspace" }).click();
		await vi.waitFor(() =>
			expect(host.workSessions.calls.setAgentEnabled).toHaveBeenCalledWith({
				workspaceId: "w-app",
				name: "code-reviewer",
				enabled: false,
			}),
		);

		await page.getByRole("button", { name: "Add agents" }).click();
		const dialog = page.getByTestId("workspace-add-agents");
		await dialog.getByRole("checkbox", { name: "Planner" }).click();
		await dialog.getByRole("switch", { name: "Share with team" }).click();
		await dialog.getByRole("button", { name: "Add & share" }).click();

		await vi.waitFor(() =>
			expect(host.workSessions.calls.setAgentEnabled).toHaveBeenLastCalledWith({
				workspaceId: "w-app",
				name: "planner",
				enabled: true,
			}),
		);
		const shared = server.requests.filter(
			(request) =>
				request.path === "/agent-builder/planner" &&
				(request.body as { scope?: string }).scope === "project",
		);
		expect(shared.map((request) => request.directory)).toEqual(["/projects/app"]);
		expect(shared[0]?.body).toMatchObject({ permission, steps: 12 });
	});

	it("keeps the selection and allows adding without sharing if permissions are unavailable", async () => {
		const { host, server } = await renderPage({ disabled: ["planner"] });
		await page.getByRole("button", { name: "Add agents" }).click();
		const dialog = page.getByTestId("workspace-add-agents");
		await dialog.getByRole("checkbox", { name: "Planner" }).click();
		const share = dialog.getByRole("switch", { name: "Share with team" });
		await share.click();
		await dialog.getByRole("button", { name: "Add & share" }).click();
		await expect
			.element(dialog.getByText(/Can't safely copy permissions for Planner/))
			.toBeVisible();
		expect(server.requests.some(({ path }) => path === "/agent-builder/planner")).toBe(false);
		expect(host.workSessions.calls.setAgentEnabled).not.toHaveBeenCalled();
		await share.click();
		await dialog.getByRole("button", { name: "Add" }).click();
		await expect.element(added().getByText("Planner")).toBeVisible();
	});

	it("overrides the default agent here and makes another agent the default", async () => {
		const { host } = await renderPage();
		const row = page.getByRole("group", { name: "Default agent" });
		await expect.element(row.getByText("Global: Code")).toBeVisible();

		await row.getByRole("button", { name: "Override Default agent" }).click();
		await row.getByRole("combobox", { name: "Default agent" }).click();
		await page.getByRole("option", { name: "Ask" }).click();
		await vi.waitFor(() =>
			expect(host.workSessions.calls.setDefaultAgent).toHaveBeenCalledWith({
				workspaceId: "w-app",
				agent: "ask",
			}),
		);

		await added().getByRole("button", { name: "Plugin reviewer actions" }).click();
		await page.getByRole("menuitem", { name: "Make default agent" }).click();
		await vi.waitFor(() =>
			expect(host.workSessions.calls.setDefaultAgent).toHaveBeenLastCalledWith({
				workspaceId: "w-app",
				agent: "plugin-reviewer",
			}),
		);
		await added().getByRole("button", { name: "Plugin reviewer actions" }).click();
		const remove = page.getByRole("menuitem", { name: "Remove from workspace" });
		await expect.element(remove).toHaveAttribute("aria-disabled", "true");
		await remove.hover();
		await expect
			.element(page.getByRole("tooltip"))
			.toHaveTextContent("Make another agent the default first.");
	});

	it("hides a global agent in this workspace only", async () => {
		const { host } = await renderPage();

		await global().getByRole("button", { name: "Ask actions" }).click();
		await page.getByRole("menuitem", { name: "Hide in this workspace" }).click();

		await vi.waitFor(() =>
			expect(host.workSessions.calls.setAgentEnabled).toHaveBeenCalledWith({
				workspaceId: "w-app",
				name: "ask",
				enabled: false,
			}),
		);
		await expect.element(global().getByText(/Hidden in this workspace/)).toBeVisible();
	});
});
