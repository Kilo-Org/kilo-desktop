import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";

import { definePlugin, KernelOs } from "@kilo-desktop/kernel";
import type { PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import {
	SettingsSection,
	type SettingsSectionImplementation,
} from "@kilo-desktop/plugin-shell/contracts";

import { WorkbookTemplatePoint, Workbooks } from "../contracts";
import { FakePages } from "../test/fake-pages";
import { bootWorkbooks, type GuestPlugin } from "../test/hosts";

const hosts: PluginHost[] = [];

afterEach(async () => {
	await Promise.all(hosts.splice(0).map((host) => host.dispose()));
});

/** A plugin contributing a Research template, and one that fails validation. */
const exampleTemplates: GuestPlugin = {
	manifest: {
		manifestVersion: 1,
		id: "example.templates",
		displayName: "Templates",
		version: "1.0.0",
		requires: { "kilo.workbooks/template": "optional" },
		contributes: {
			extensions: { "kilo.workbooks/template": [{ id: "research" }, { id: "broken" }] },
		},
	},
	main: definePlugin({
		activate(sdk) {
			sdk.extensions.implement(WorkbookTemplatePoint, "research", {
				read: () => ({
					id: "research",
					name: "Research",
					description: "Find things out and write them up.",
					guide: "## Sources\n\nCite every source you use.",
					pages: [
						{ title: "Brief", home: true, sections: [{ type: "goal" }] },
						{
							title: "Sources",
							sections: [{ type: "log", collects: "Where each fact came from." }],
						},
					],
				}),
			});
			sdk.extensions.implement(WorkbookTemplatePoint, "broken", {
				read: () => ({ id: "broken", name: "Broken" }),
			});
		},
	}),
};

interface SettingsOptions {
	readonly others?: readonly GuestPlugin[];
	readonly flag?: boolean;
	readonly pages?: FakePages;
}

async function boot(options: SettingsOptions = {}) {
	const booted = await bootWorkbooks({
		...(options.others ? { others: options.others } : {}),
		...(options.flag === undefined ? {} : { flag: options.flag }),
		...(options.pages ? { pages: options.pages } : {}),
	});
	hosts.push(booted.host);
	return booted;
}

function render(host: PluginHost) {
	host.renderSlot(
		SettingsSection,
		{},
		{
			select: (section: SettingsSectionImplementation) => section.component,
		},
	);
}

async function renderSettings(options: SettingsOptions = {}) {
	const { host } = await boot(options);
	render(host);
	return host;
}

/** Records the URLs the window asks the OS to open. */
function captureOpened(host: PluginHost): string[] {
	const opened: string[] = [];
	host.main.kernelSdk.domainObjects.provide(KernelOs, {
		initialState: {},
		methods: {
			openExternal: ({ url }) => {
				opened.push(url);
				return true;
			},
			showItemInFolder: () => undefined,
			showLogs: () => ({ revealed: false }),
			logFilePath: () => "",
		},
	});
	return opened;
}

const workbookRow = (id: string) => page.getByTestId(`workbooks-settings-workbook-${id}`);
/** A locator's text, read whenever it is polled. */
const text = (locator: Locator) => locator.query()?.textContent ?? "";

const card = (id: string) => page.getByTestId(`workbooks-settings-template-${id}`);
const details = (id: string) => page.getByTestId(`workbooks-settings-template-details-${id}`);

describe("Settings → Workbooks: your workbooks", () => {
	it("lists the workbooks found in Pages, most recently used first, with their template", async () => {
		const pages = new FakePages();
		const older = pages.addProject("From the old laptop", "Workbook · Spike · workspace: W", [
			"Decisions",
		]);
		const newer = pages.addProject("Holiday plans", "Workbook · Blank (blank)", ["Notes"]);
		pages.addProject("Not mine", "Not a workbook");
		const { host } = await boot({ pages });
		const created = await host.invoke(Workbooks, "create", {
			workspaceId: "ws-1",
			templateId: "coding",
			name: "Fix the server bug",
			values: { goal: "g" },
		});
		render(host);

		await expect.poll(() => text(workbookRow(older))).toContain("From the old laptop");
		expect(text(workbookRow(older))).toContain("Spike");
		expect(text(workbookRow(newer))).toContain("Blank");
		expect(text(workbookRow(created.id))).toContain("Coding");
		const rows = page.getByTestId("workbooks-settings-workbooks").element();
		const order = [...rows.querySelectorAll("[data-workbook-id]")].map((row) =>
			row.getAttribute("data-workbook-id"),
		);
		expect(order).toHaveLength(3);
		expect(order.indexOf(newer)).toBeLessThan(order.indexOf(older));
		expect(rows.textContent).not.toContain("Not mine");
	});

	it("opens a workbook in Pages", async () => {
		const { host } = await boot();
		const opened = captureOpened(host);
		const workbook = await host.invoke(Workbooks, "create", {
			workspaceId: "ws-1",
			templateId: "coding",
			name: "Fix the server bug",
			values: { goal: "g" },
		});
		render(host);

		await userEvent.click(page.getByTestId(`workbooks-settings-workbook-open-${workbook.id}`));

		await expect.poll(() => opened).toEqual([workbook.url]);
	});

	it("creates a workbook with the New workbook wizard, outside any workspace", async () => {
		const pages = new FakePages();
		const { host } = await boot({ pages });
		render(host);

		await userEvent.click(page.getByTestId("workbooks-settings-new"));
		await userEvent.click(page.getByTestId("workbooks-template-coding"));
		await userEvent.fill(page.getByTestId("workbooks-name").element(), "Fix the server bug");
		await userEvent.fill(page.getByTestId("workbooks-field-goal").element(), "Fix it");
		await userEvent.click(page.getByTestId("workbooks-create"));

		await expect.element(page.getByTestId("workbooks-new-dialog")).not.toBeInTheDocument();
		const [workbook] = host.renderer.kernelSdk.domainObjects.get(Workbooks)!.getState().workbooks;
		expect(workbook).toMatchObject({
			name: "Fix the server bug",
			templateId: "coding",
			usedIn: [],
		});
		await expect.poll(() => text(workbookRow(workbook!.id))).toContain("Fix the server bug");
		expect(pages.projects.size).toBe(1);
	});

	it("keeps the wizard open, saying why, when the workbook can't be created", async () => {
		const pages = new FakePages();
		pages.failOn = "create_project";
		const { host } = await boot({ pages });
		render(host);

		await userEvent.click(page.getByTestId("workbooks-settings-new"));
		await userEvent.click(page.getByTestId("workbooks-template-blank"));
		await userEvent.fill(page.getByTestId("workbooks-name").element(), "Holiday plans");
		await userEvent.fill(page.getByTestId("workbooks-field-goal").element(), "Plan it");
		await userEvent.click(page.getByTestId("workbooks-create"));

		await expect.element(page.getByTestId("workbooks-start-error")).toBeVisible();
		await expect.element(page.getByTestId("workbooks-new-dialog")).toBeVisible();
		expect(host.renderer.kernelSdk.domainObjects.get(Workbooks)!.getState().workbooks).toEqual([]);
	});

	it("says when there are no workbooks yet", async () => {
		await renderSettings();

		await expect
			.poll(() => text(page.getByTestId("workbooks-settings-no-workbooks")))
			.toContain("No workbooks yet");
	});

	it("says why it couldn't read the workbooks from Pages, keeping the last list", async () => {
		const pages = new FakePages();
		const { host } = await boot({ pages });
		const workbook = await host.invoke(Workbooks, "create", {
			workspaceId: "ws-1",
			templateId: "coding",
			name: "Fix the server bug",
			values: { goal: "g" },
		});
		pages.failOn = "list_projects";
		render(host);

		await expect
			.poll(() => text(page.getByTestId("workbooks-settings-refresh-error")))
			.toContain("list_projects failed");
		expect(text(workbookRow(workbook.id))).toContain("Fix the server bug");

		pages.failOn = null;
		await userEvent.click(page.getByTestId("workbooks-settings-refresh"));
		await expect
			.element(page.getByTestId("workbooks-settings-refresh-error"))
			.not.toBeInTheDocument();
	});
});

describe("Settings → Workbooks: templates", () => {
	it("shows a card for each template on offer, folded", async () => {
		await renderSettings({ others: [exampleTemplates] });

		await expect.poll(() => text(card("coding"))).toContain("Coding");
		await expect.poll(() => text(card("coding"))).toContain("Build or change software");
		await expect.poll(() => text(card("blank"))).toContain("Blank");
		await expect.poll(() => text(card("research"))).toContain("Research");
		await expect.poll(() => text(card("research"))).toContain("example.templates");
		await expect.poll(() => text(card("coding"))).toContain("Built in");
		await expect.element(details("coding")).not.toBeInTheDocument();
	});

	it("expands a template to show its Brief questions, pages with their sections, and agent guide", async () => {
		await renderSettings();

		await userEvent.click(page.getByTestId("workbooks-settings-template-toggle-coding"));

		const coding = details("coding");
		await expect.element(coding).toBeVisible();
		await expect
			.poll(() => text(coding.getByTestId("workbooks-settings-page-brief")))
			.toContain("Acceptance criteria");
		await expect
			.poll(() => text(coding.getByTestId("workbooks-settings-page-brief")))
			.toContain("Conditions that prove the goal is met");
		await expect
			.poll(() => text(coding.getByTestId("workbooks-settings-page-plan")))
			.toContain("PlanPlanplanThe work, in order");
		const pageOrder = [
			...coding.element().querySelectorAll("[data-qa-id^='workbooks-settings-page-']"),
		].map((group) => group.getAttribute("data-qa-id")!.replace("workbooks-settings-page-", ""));
		expect(pageOrder).toEqual(["brief", "plan", "follow-ups", "decisions-findings", "change-log"]);
		await expect.element(coding.getByTestId("workbooks-settings-page-change-log")).toBeVisible();
		await expect
			.poll(() => text(coding.getByTestId("workbooks-settings-questions")))
			.toBe("GoalrequiredContext and linksoptional");

		await userEvent.click(coding.getByTestId("workbooks-settings-guide-toggle"));
		await expect
			.poll(() => text(coding.getByTestId("workbooks-settings-guide")))
			.toContain("This is the agent guide for this workbook.");

		await userEvent.click(page.getByTestId("workbooks-settings-template-toggle-coding"));
		await expect.element(details("coding")).not.toBeInTheDocument();
	});

	it("renders a contributed template's guide as markdown", async () => {
		await renderSettings({ others: [exampleTemplates] });

		await userEvent.click(page.getByTestId("workbooks-settings-template-toggle-research"));
		await userEvent.click(details("research").getByTestId("workbooks-settings-guide-toggle"));

		await expect
			.element(details("research").getByRole("heading", { name: "Sources" }))
			.toBeVisible();
		await expect
			.poll(() => text(details("research").getByTestId("workbooks-settings-page-sources")))
			.toContain("Where each fact came from.");
	});

	it("says which templates were skipped, and why", async () => {
		await renderSettings({ others: [exampleTemplates] });

		await expect
			.poll(() => text(page.getByTestId("workbooks-settings-issues")))
			.toContain("example.templates/broken");
		await expect.element(card("broken")).not.toBeInTheDocument();
	});

	it("isn't offered while the workbooks flag is off", async () => {
		const host = await renderSettings({ flag: false });

		expect(host.renderer.kernelSdk.extensions.list(SettingsSection)).toEqual([]);
	});
});
