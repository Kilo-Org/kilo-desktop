import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { definePlugin } from "@kilo-desktop/kernel";
import { testManifest } from "@kilo-desktop/kernel/testing";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { expectSettingTargets } from "@kilo-desktop/plugin-shell/testing";

import {
	AutoArchiveRule,
	CleanupSection,
	INACTIVE_AUTO_ARCHIVE_RULE,
	SESSION_CLEANUP_FLAG,
} from "../../contracts";
import { renderWorkSessions, type GuestPlugin } from "../../testing";

const pullRequestRules: GuestPlugin = {
	manifest: testManifest("kilo.git", {
		requires: { "kilo.work-sessions/auto-archive-rule": "optional" },
		contributes: {
			extensions: {
				"kilo.work-sessions/auto-archive-rule": [
					{
						id: "pending",
						title: "Wait for pull requests",
						description: "Wait until pull request status is checked before cleaning up.",
						configurable: false,
					},
					{
						id: "merged",
						title: "When pull request is merged",
						defaultEnabled: false,
					},
					{
						id: "closed",
						title: "When pull request is closed",
						defaultEnabled: false,
					},
					{
						id: "keep",
						title: "Keep sessions with an open pull request",
						parent: INACTIVE_AUTO_ARCHIVE_RULE,
					},
				],
			},
		},
	}),
	main: definePlugin({
		activate(sdk) {
			for (const id of ["pending", "merged", "closed", "keep"]) {
				sdk.extensions.implement(AutoArchiveRule, id, { evaluate: () => null });
			}
		},
	}),
};

const ruleSelect = (key: string) => page.getByTestId(`auto-archive-rule-${key.replace("/", "-")}`);
const ruleOption = (key: string, action: "off" | "archive" | "delete") =>
	page.getByTestId(`auto-archive-rule-${key.replace("/", "-")}-${action}`);
const toggle = (title: string) => page.getByRole("switch", { name: title });
const days = () => page.getByTestId("auto-archive-inactive-days");

async function openCleanupSettings(options: Parameters<typeof renderWorkSessions>[0] = {}) {
	const rendered = await renderWorkSessions({
		guests: [pullRequestRules],
		flags: { [SESSION_CLEANUP_FLAG]: true, ...options.flags },
		...options,
	});
	await rendered.host.renderer.kernelSdk.domainObjects
		.get(Navigation)!
		.methods.openSettings({ section: "cleanup" });
	await expect.element(page.getByTestId("cleanup-settings")).toBeVisible();
	await expect.element(page.getByTestId("auto-archive-settings")).toBeVisible();
	return rendered;
}

describe("Cleanup settings", () => {
	it("shows the Sessions section with every configurable rule defaulting to Off, and no row for always-on rules", async () => {
		await openCleanupSettings();

		await expect
			.element(page.getByTestId("cleanup-section-kilo.work-sessions-sessions"))
			.toBeVisible();
		await expect.element(page.getByText("Sessions", { exact: true })).toBeVisible();
		await expect.element(ruleSelect(INACTIVE_AUTO_ARCHIVE_RULE).getByText("Off")).toBeVisible();
		await expect.element(ruleSelect("kilo.git/merged").getByText("Off")).toBeVisible();
		await expect.element(ruleSelect("kilo.git/closed").getByText("Off")).toBeVisible();
		await expect.element(toggle("Keep sessions with an open pull request")).not.toBeInTheDocument();
		await expect.element(days()).not.toBeInTheDocument();
		await expect
			.element(page.getByTestId("auto-archive-rule-kilo.git-pending"))
			.not.toBeInTheDocument();
	});

	it("reveals child options on Archive/Delete, switches label to Delete after on Delete, and saves actions and days", async () => {
		const { main } = await openCleanupSettings();

		await ruleSelect(INACTIVE_AUTO_ARCHIVE_RULE).click();
		await ruleOption(INACTIVE_AUTO_ARCHIVE_RULE, "archive").click();
		await expect.element(page.getByText("Archive after")).toBeVisible();
		await expect.element(days()).toHaveValue(7);
		await expect.element(toggle("Keep sessions with an open pull request")).not.toBeChecked();

		await ruleSelect(INACTIVE_AUTO_ARCHIVE_RULE).click();
		await ruleOption(INACTIVE_AUTO_ARCHIVE_RULE, "delete").click();
		await expect.element(page.getByText("Delete after")).toBeVisible();
		await toggle("Keep sessions with an open pull request").click();

		await days().fill("400");
		await expect
			.element(page.getByText("Enter a whole number of days from 1 to 365."))
			.toBeVisible();
		expect(main.autoArchive().state.inactiveDays).toBe(7);
		await days().fill("14");
		await userEvent.keyboard("{Enter}");

		// Enabling Delete confirms with a preview count before persisting.
		await expect.element(page.getByTestId("auto-archive-delete-confirm")).toBeVisible();
		await expect.element(page.getByText(/No existing sessions currently match/)).toBeVisible();
		await page.getByTestId("auto-archive-delete-accept").click();

		await expect
			.poll(() => main.autoArchive().state)
			.toEqual({
				rules: { [INACTIVE_AUTO_ARCHIVE_RULE]: true, "kilo.git/keep": true },
				actions: { [INACTIVE_AUTO_ARCHIVE_RULE]: "delete" },
				inactiveDays: 14,
			});

		await ruleSelect(INACTIVE_AUTO_ARCHIVE_RULE).click();
		await ruleOption(INACTIVE_AUTO_ARCHIVE_RULE, "off").click();
		await expect.element(toggle("Keep sessions with an open pull request")).not.toBeInTheDocument();
		await expect.element(days()).not.toBeInTheDocument();
	});

	it("renders contributed cleanup sections alongside Sessions in priority order", async () => {
		const worktreesGuest: GuestPlugin = {
			manifest: testManifest("kilo.test-worktrees", {
				requires: { "kilo.work-sessions/cleanup-section": "optional" },
				contributes: {
					extensions: {
						"kilo.work-sessions/cleanup-section": [
							{
								id: "worktrees",
								title: "Worktrees",
								description: "Clean up unused worktrees.",
								priority: 50,
							},
						],
					},
				},
			}),
			web: definePlugin({
				activate(sdk) {
					sdk.extensions.implement(CleanupSection, "worktrees", () => (
						<div data-qa-id="test-worktrees-body">Worktree controls</div>
					));
				},
			}),
		};

		await openCleanupSettings({ guests: [pullRequestRules, worktreesGuest] });

		await expect.element(page.getByTestId("test-worktrees-body")).toBeVisible();
		const legends = Array.from(
			document.querySelectorAll("[data-slot='field-legend']"),
			(element) => element.textContent,
		);
		expect(legends).toEqual(["Sessions", "Worktrees"]);
	});

	it("marks every contributed setting target for Settings search", async () => {
		const { host } = await openCleanupSettings();
		await expectSettingTargets(host.renderer, "kilo.work-sessions");
	});

	it("hides the Cleanup tab while the session-cleanup flag is off", async () => {
		const rendered = await renderWorkSessions({ guests: [pullRequestRules] });
		await rendered.host.renderer.kernelSdk.domainObjects.get(Navigation)!.methods.openSettings({});
		await expect.element(page.getByTestId("settings-section-cleanup")).not.toBeInTheDocument();
	});

	it("never commits a Delete draft on blur, confirms immediate Delete rules, and cancels cleanly", async () => {
		const { main } = await openCleanupSettings();

		// Switching Inactive sessions to Delete opens an uncommitted draft with Save/Cancel.
		await ruleSelect(INACTIVE_AUTO_ARCHIVE_RULE).click();
		await ruleOption(INACTIVE_AUTO_ARCHIVE_RULE, "delete").click();
		await expect.element(days()).toBeVisible();

		// Clicking away from the row does not auto-save or sweep.
		await page.getByText("Sessions", { exact: true }).click();
		expect(main.autoArchive().state.actions[INACTIVE_AUTO_ARCHIVE_RULE]).toBeUndefined();
		await expect.element(days()).toBeVisible();

		// Clicking Save opens confirmation; cancelling leaves the draft unsaved.
		await page.getByTestId("auto-archive-rule-kilo.work-sessions-inactive-save").click();
		await expect.element(page.getByTestId("auto-archive-delete-confirm")).toBeVisible();
		await page.getByTestId("auto-archive-delete-cancel").click();
		expect(main.autoArchive().state.actions[INACTIVE_AUTO_ARCHIVE_RULE]).toBeUndefined();

		// Clicking Cancel discards the draft.
		await page.getByTestId("auto-archive-rule-kilo.work-sessions-inactive-cancel").click();
		await expect.element(days()).not.toBeInTheDocument();
		expect(main.autoArchive().state.actions[INACTIVE_AUTO_ARCHIVE_RULE]).toBeUndefined();

		// Immediate rules also require confirmation before enabling Delete.
		await ruleSelect("kilo.git/merged").click();
		await ruleOption("kilo.git/merged", "delete").click();
		await expect.element(page.getByTestId("auto-archive-delete-confirm")).toBeVisible();
		await page.getByTestId("auto-archive-delete-cancel").click();
		expect(main.autoArchive().state.actions["kilo.git/merged"]).toBeUndefined();

		await ruleSelect("kilo.git/merged").click();
		await ruleOption("kilo.git/merged", "delete").click();
		await page.getByTestId("auto-archive-delete-accept").click();
		await expect.poll(() => main.autoArchive().state.actions["kilo.git/merged"]).toBe("delete");
	});
});
