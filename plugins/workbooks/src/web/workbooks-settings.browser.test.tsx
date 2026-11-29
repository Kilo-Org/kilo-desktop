import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";

import { definePlugin } from "@kilo-desktop/kernel";
import type { PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import {
	SettingsSection,
	type SettingsSectionImplementation,
} from "@kilo-desktop/plugin-shell/contracts";

import { WorkbookTemplatePoint } from "../contracts";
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

async function renderSettings(options: { others?: readonly GuestPlugin[]; flag?: boolean } = {}) {
	const { host } = await bootWorkbooks({
		...(options.others ? { others: options.others } : {}),
		...(options.flag === undefined ? {} : { flag: options.flag }),
	});
	hosts.push(host);
	host.renderSlot(
		SettingsSection,
		{},
		{
			select: (section: SettingsSectionImplementation) => section.component,
		},
	);
	return host;
}

/** A locator's text, read whenever it is polled. */
const text = (locator: Locator) => locator.query()?.textContent ?? "";

const card = (id: string) => page.getByTestId(`workbooks-settings-template-${id}`);
const details = (id: string) => page.getByTestId(`workbooks-settings-template-details-${id}`);

describe("Settings → Workbooks", () => {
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

	it("expands a template to show its Brief questions, pages and sections, and agent guide", async () => {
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
		await expect.element(coding.getByTestId("workbooks-settings-page-plan")).toBeVisible();
		await expect.element(coding.getByTestId("workbooks-settings-page-change-log")).toBeVisible();
		await expect
			.poll(() => text(coding.getByTestId("workbooks-settings-questions")))
			.toContain("Goal");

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
