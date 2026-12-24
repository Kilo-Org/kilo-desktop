import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { FakeKiloServer } from "../../test/fake-kilo-server";
import type { FakeWorkSessionsMainOptions } from "../../test/fake-work-sessions";
import { renderInKernel } from "../../test/kernel-harness";
import { AgentsSettings } from "./AgentsSettings";

afterEach(() => cleanup());

async function renderAgents(
	agents: Record<string, unknown>[],
	generated?: Record<string, unknown>,
	workSessions?: FakeWorkSessionsMainOptions,
) {
	const server = new FakeKiloServer();
	server.agents = agents;
	server.install();
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const host = await renderInKernel(
		<QueryClientProvider client={client}>
			<AgentsSettings />
		</QueryClientProvider>,
		{
			core: { server, ...(generated ? { generated } : {}) },
			...(workSessions ? { workSessions } : {}),
		},
	);
	await expect.element(page.getByRole("region", { name: "Built-in" })).toBeVisible();
	return { server, host };
}

const section = (name: string) => page.getByRole("region", { name });
const agentPage = () => page.getByTestId("agent-page");
const row = (name: string) => page.getByRole("group", { name });
const savedBody = (server: FakeKiloServer) =>
	server.requests.filter((request) => request.path.startsWith("/agent-builder/")).at(-1)?.body;

describe("Settings → AI → Agents", () => {
	it("lists my agents, my organization's and Kilo's built-ins, leaving out hidden ones", async () => {
		await renderAgents([
			{ name: "code", mode: "primary", native: true, description: "Full edit access" },
			{ name: "title", mode: "primary", native: true, hidden: true },
			{ name: "security-reviewer", mode: "subagent", source: "organization" },
			{
				name: "planner",
				mode: "all",
				description: "Plans work",
				model: { providerID: "acme", modelID: "deep-2" },
			},
		]);

		await expect.element(section("My agents").getByText("Planner")).toBeVisible();
		await expect
			.element(row("Planner").getByText("Deep Two · Pick or helper · Plans work"))
			.toBeVisible();
		await expect.element(section("From Anaconda").getByText("Security reviewer")).toBeVisible();
		await expect.element(section("Built-in").getByText("Code")).toBeVisible();
		await expect.element(page.getByText("Title")).not.toBeInTheDocument();
	});

	it("hides the organization section when it publishes no agents", async () => {
		await renderAgents([{ name: "code", mode: "primary", native: true }]);

		await expect.element(section("From Anaconda")).not.toBeInTheDocument();
		await expect.element(page.getByText(/No agents yet/)).toBeVisible();
	});

	it("drafts an agent from a description, then creates it after review", async () => {
		const { server, host } = await renderAgents([{ name: "code", mode: "primary", native: true }], {
			title: "Accessibility reviewer",
			description: "Reviews UI changes for accessibility issues",
			prompt: "Review changed UI files for WCAG 2.2 AA.",
			access: "read-only",
			paths: [],
			callable: true,
		});

		await page.getByRole("button", { name: "New agent" }).click();
		const dialog = page.getByTestId("new-agent-dialog");
		await expect.element(dialog.getByText("1 of 2")).toBeVisible();
		await dialog
			.getByRole("textbox", { name: "What should this agent do?" })
			.fill("Reviews PRs for a11y");
		await dialog.getByRole("button", { name: "Draft agent" }).click();

		await expect
			.element(dialog.getByRole("heading", { name: "New agent · Review the draft" }))
			.toBeVisible();
		await expect
			.element(dialog.getByRole("textbox", { name: "Name" }))
			.toHaveValue("Accessibility reviewer");
		expect(host.core.calls.generate).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: "Reviews PRs for a11y",
				directory: server.connection.globalDirectory,
			}),
		);
		await dialog.getByRole("button", { name: "Create agent" }).click();

		await expect
			.element(agentPage().getByRole("heading", { name: "Accessibility reviewer" }))
			.toBeVisible();
		expect(savedBody(server)).toMatchObject({
			id: "accessibility-reviewer",
			mode: "all",
			prompt: "Review changed UI files for WCAG 2.2 AA.",
			permission: { edit: "deny", bash: "ask" },
		});
	});

	it("starts blank, asking for paths when it may edit only some", async () => {
		const { server } = await renderAgents([{ name: "code", mode: "primary", native: true }]);

		await page.getByRole("button", { name: "New agent" }).click();
		const dialog = page.getByTestId("new-agent-dialog");
		await dialog.getByRole("radio", { name: "Start blank" }).click();
		await dialog.getByRole("button", { name: "Continue" }).click();
		await dialog.getByRole("textbox", { name: "Name" }).fill("Release helper");
		await dialog.getByRole("textbox", { name: "When to use it" }).fill("Prepares releases");
		await dialog.getByRole("textbox", { name: "Instructions" }).fill("Write the notes.");
		await dialog.getByRole("radio", { name: "Edit some paths" }).click();
		await expect.element(dialog.getByRole("button", { name: "Create agent" })).toBeDisabled();
		await dialog.getByRole("textbox", { name: "Paths it can edit" }).fill("CHANGELOG.md");
		await dialog.getByRole("button", { name: "Create agent" }).click();

		await expect
			.element(agentPage().getByRole("heading", { name: "Release helper" }))
			.toBeVisible();
		expect(savedBody(server)).toMatchObject({
			id: "release-helper",
			permission: { edit: { "*": "deny", "CHANGELOG.md": "allow" }, bash: "ask" },
		});
	});

	it("starts from an existing agent, picked from the library", async () => {
		const { server } = await renderAgents([
			{ name: "code", mode: "primary", native: true },
			{ name: "planner", mode: "primary", description: "Plans", prompt: "Plan first." },
		]);

		await page.getByRole("button", { name: "New agent" }).click();
		const dialog = page.getByTestId("new-agent-dialog");
		await dialog.getByRole("radio", { name: "Start from an agent" }).click();
		await dialog.getByRole("option", { name: /Planner/ }).click();
		await dialog.getByRole("button", { name: "Copy Planner" }).click();
		await expect.element(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Planner copy");
		await dialog.getByRole("button", { name: "Create agent" }).click();

		await expect.element(agentPage().getByRole("heading", { name: "Planner copy" })).toBeVisible();
		expect(savedBody(server)).toMatchObject({ id: "planner-copy", prompt: "Plan first." });
	});

	it("opens my agent's page, saving each change to its file, and deletes it from there", async () => {
		const { host, server } = await renderAgents([
			{
				name: "planner",
				mode: "primary",
				description: "Plans",
				prompt: "Plan.",
				model: { providerID: "acme", modelID: "deep-2" },
				permission: [],
			},
		]);

		await page.getByRole("button", { name: "Open Planner" }).click();
		await expect.element(agentPage().getByRole("heading", { name: "Planner" })).toBeVisible();
		await expect.element(agentPage().getByText(/^Mine/)).toBeVisible();

		await agentPage().getByRole("combobox", { name: "Reasoning effort" }).click();
		await page.getByRole("option", { name: "High" }).click();
		await vi.waitFor(() =>
			expect(host.core.calls.updateAgent).toHaveBeenLastCalledWith({
				name: "planner",
				changes: { variant: "high" },
			}),
		);

		await agentPage().getByRole("radio", { name: "Focused" }).click();
		await vi.waitFor(() =>
			expect(host.core.calls.updateAgent).toHaveBeenLastCalledWith({
				name: "planner",
				changes: { temperature: 0.2 },
			}),
		);
		await agentPage().getByRole("button", { name: "More steps" }).click();
		await vi.waitFor(() =>
			expect(host.core.calls.updateAgent).toHaveBeenLastCalledWith({
				name: "planner",
				changes: { steps: 20 },
			}),
		);

		const prompt = agentPage().getByRole("textbox", { name: "Prompt" });
		await prompt.fill("Plan carefully.");
		await agentPage().getByRole("textbox", { name: "When to use it" }).click();
		await vi.waitFor(() =>
			expect(host.core.calls.updateAgent).toHaveBeenLastCalledWith({
				name: "planner",
				changes: { prompt: "Plan carefully." },
			}),
		);

		await agentPage()
			.getByRole("button", { name: /More options/ })
			.click();
		await agentPage().getByRole("switch", { name: "Hidden" }).click();
		await vi.waitFor(() =>
			expect(host.core.calls.updateAgent).toHaveBeenLastCalledWith({
				name: "planner",
				changes: { hidden: true },
			}),
		);

		await agentPage().getByRole("button", { name: "Planner actions" }).click();
		await page.getByRole("menuitem", { name: "Delete…" }).click();
		await page.getByTestId("agents-delete-dialog").getByRole("button", { name: "Delete" }).click();

		await expect.element(section("My agents").getByText(/No agents yet/)).toBeVisible();
		expect(server.requests.some((request) => request.path === "/kilocode/agent/remove")).toBe(true);
	});

	it("shows a built-in agent's page read-only, offering Duplicate", async () => {
		await renderAgents([
			{ name: "ask", mode: "primary", native: true, description: "Answers", prompt: "Answer." },
		]);

		await page.getByRole("button", { name: "Open Ask" }).click();

		await expect.element(agentPage().getByText(/^Built-in/)).toBeVisible();
		await expect.element(agentPage().getByRole("textbox", { name: "Prompt" })).toBeDisabled();
		await expect.element(agentPage().getByRole("radio", { name: "Focused" })).toBeDisabled();
		await agentPage().getByRole("button", { name: "Ask actions" }).click();
		await expect.element(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
		await expect.element(page.getByRole("menuitem", { name: "Delete…" })).not.toBeInTheDocument();
		await userEvent.keyboard("{Escape}");
	});

	it("duplicates a built-in agent under a new name, and offers no Edit or Delete for it", async () => {
		const { server } = await renderAgents([
			{ name: "ask", mode: "primary", native: true, description: "Answers", prompt: "Answer." },
		]);

		await row("Ask").getByRole("button", { name: "Ask actions" }).click();
		await expect.element(page.getByRole("menuitem", { name: "Edit" })).not.toBeInTheDocument();
		await expect.element(page.getByRole("menuitem", { name: "Delete…" })).not.toBeInTheDocument();
		await page.getByRole("menuitem", { name: "Duplicate" }).click();
		await page.getByRole("button", { name: "Create agent" }).click();

		await expect.element(agentPage().getByRole("heading", { name: "Ask copy" })).toBeVisible();
		expect(savedBody(server)).toMatchObject({ id: "ask-copy", prompt: "Answer." });
	});

	it("turns a built-in agent off in the app and back on", async () => {
		const { host } = await renderAgents([{ name: "ask", mode: "primary", native: true }]);

		await row("Ask").getByRole("button", { name: "Ask actions" }).click();
		const disable = page.getByRole("menuitem", { name: "Disable" });
		await disable.hover();
		await expect
			.element(page.getByRole("tooltip"))
			.toHaveTextContent(
				"Hides this agent in all workspaces. Kilo will restart to apply the change.",
			);
		await disable.click();

		await vi.waitFor(() =>
			expect(host.core.calls.setAgentDisabled).toHaveBeenCalledWith({
				name: "ask",
				disabled: true,
			}),
		);
		await expect.element(row("Ask").getByText("Disabled")).toBeVisible();

		row("Ask").getByRole("button", { name: "Ask actions" }).element().focus();
		await userEvent.keyboard("{ArrowDown}");
		await expect.element(page.getByRole("menuitem", { name: "Enable" })).toHaveFocus();
		await expect
			.element(page.getByRole("tooltip"))
			.toHaveTextContent(
				"Makes this agent available in all workspaces. Kilo will restart to apply the change.",
			);
		await page.getByRole("menuitem", { name: "Enable" }).click();
		await vi.waitFor(() =>
			expect(host.core.calls.setAgentDisabled).toHaveBeenLastCalledWith({
				name: "ask",
				disabled: false,
			}),
		);
	});

	it("colours agent icons as the chat box's agent picker does", async () => {
		await renderAgents([
			{ name: "plan", mode: "primary", native: true },
			{ name: "code", mode: "primary", native: true },
			{ name: "planner", mode: "primary", color: "#A855F7" },
		]);

		const iconColor = (name: string) => {
			const icon = page.getByTestId(`agents-row-${name}`).element().querySelector("svg");
			return icon?.parentElement?.style.color;
		};
		await expect.poll(() => iconColor("plan")).toBe("rgb(249, 115, 22)");
		expect(iconColor("planner")).toBe("rgb(168, 85, 247)");
		expect(iconColor("code")).toBe("");
	});

	it("keeps an agent in the list while Kilo restarts after turning it back on", async () => {
		const { server } = await renderAgents([
			{ name: "ask", mode: "primary", native: true, description: "Answers" },
		]);

		await row("Ask").getByRole("button", { name: "Ask actions" }).click();
		await page.getByRole("menuitem", { name: "Disable" }).click();
		await expect.element(row("Ask").getByText("Disabled")).toBeVisible();

		await row("Ask").getByRole("button", { name: "Ask actions" }).click();
		await page.getByRole("menuitem", { name: "Enable" }).click();

		// Kilo hasn't restarted yet, so it still leaves Ask out.
		await expect.element(row("Ask").getByText(/Answers/)).toBeVisible();
		await expect.element(row("Ask").getByText("Disabled")).not.toBeInTheDocument();
		expect(server.agents.some((agent) => agent.name === "ask")).toBe(false);
	});

	it("confirms the new agent and turns it off in the workspaces left unchosen", async () => {
		const workspace = (id: string, name: string, path: string) => ({
			id,
			name,
			folders: [{ id: `${id}-f`, path, isPrimary: true, position: 0 }],
			createdAt: 1,
			updatedAt: 1,
		});
		const { server, host } = await renderAgents(
			[{ name: "code", mode: "primary", native: true }],
			undefined,
			{
				workspaceConfig: true,
				workspaces: [
					workspace("w-app", "agentic-desktop", "/projects/app"),
					workspace("w-docs", "kilocode", "/projects/docs"),
				],
			},
		);

		await page.getByRole("button", { name: "New agent" }).click();
		const dialog = page.getByTestId("new-agent-dialog");
		await dialog.getByRole("radio", { name: "Start blank" }).click();
		await dialog.getByRole("button", { name: "Continue" }).click();
		await dialog.getByRole("textbox", { name: "Name" }).fill("Release helper");
		await dialog.getByRole("textbox", { name: "When to use it" }).fill("Prepares releases");
		await dialog.getByRole("textbox", { name: "Instructions" }).fill("Write the notes.");
		await dialog.getByRole("button", { name: "Create agent" }).click();

		const created = page.getByTestId("agent-created");
		await expect.element(created.getByRole("heading", { name: "Agent created" })).toBeVisible();
		await expect.element(created.getByText("Current")).toBeVisible();
		await expect.element(created.getByRole("switch", { name: "Use in kilocode" })).toBeChecked();
		await created.getByRole("switch", { name: "Use in kilocode" }).click();
		await created.getByText("Also share with each repo's team").click();
		await created.getByRole("button", { name: "Done" }).click();

		await expect.element(created).not.toBeInTheDocument();
		expect(host.workSessions.calls.setAgentEnabled).toHaveBeenCalledWith({
			workspaceId: "w-docs",
			name: "release-helper",
			enabled: false,
		});
		expect(host.workSessions.calls.setAgentEnabled).toHaveBeenCalledTimes(1);
		const shared = server.requests.filter(
			(request) =>
				request.path === "/agent-builder/release-helper" &&
				(request.body as { scope?: string }).scope === "project",
		);
		expect(shared.map((request) => request.directory)).toEqual(["/projects/app"]);
	});

	it("sets the default agent for all workspaces alongside the library", async () => {
		await page.viewport(1280, 900);
		const { host } = await renderAgents(
			[
				{ name: "code", mode: "primary", native: true },
				{ name: "ask", mode: "primary", native: true },
			],
			undefined,
			{ workspaceConfig: true },
		);
		const row = page.getByRole("group", { name: "Default agent" });
		await expect.element(row.getByText("Used by all")).toBeVisible();

		await row.getByRole("combobox", { name: "Default agent" }).click();
		await page.getByRole("option", { name: "Ask" }).click();

		await vi.waitFor(() =>
			expect(host.workSessions.calls.setDefaultAgent).toHaveBeenCalledWith({
				workspaceId: null,
				agent: "ask",
			}),
		);
	});
});
