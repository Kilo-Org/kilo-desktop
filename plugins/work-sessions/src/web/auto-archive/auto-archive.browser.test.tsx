import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { definePlugin } from "@kilo-desktop/kernel";
import { testManifest } from "@kilo-desktop/kernel/testing";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import { AutoArchiveRule, INACTIVE_AUTO_ARCHIVE_RULE } from "../../contracts";
import { renderWorkSessions, type GuestPlugin } from "../../testing";

/** Pull request rules as kilo.git contributes them. */
const pullRequestRules: GuestPlugin = {
	manifest: testManifest("kilo.git", {
		contributes: {
			extensions: {
				"kilo.work-sessions/auto-archive-rule": [
					{
						id: "closed",
						title: "Archive when pull request is closed",
						description:
							"Sessions whose pull request is closed without merging are archived automatically.",
						configurable: false,
					},
					{ id: "merged", title: "Archive when pull request is merged", defaultEnabled: true },
					{
						id: "keep",
						title: "Keep sessions with a pull request",
						parent: INACTIVE_AUTO_ARCHIVE_RULE,
					},
				],
			},
		},
	}),
	main: definePlugin({
		activate(sdk) {
			for (const id of ["closed", "merged", "keep"]) {
				sdk.extensions.implement(AutoArchiveRule, id, { evaluate: () => null });
			}
		},
	}),
};

const toggle = (title: string) => page.getByRole("switch", { name: title });
const days = () => page.getByTestId("auto-archive-inactive-days");

async function openSessionsSettings(options: Parameters<typeof renderWorkSessions>[0] = {}) {
	const rendered = await renderWorkSessions({ guests: [pullRequestRules], ...options });
	await rendered.host.renderer.kernelSdk.domainObjects
		.get(Navigation)!
		.methods.openSettings({ section: "sessions" });
	await expect.element(page.getByTestId("auto-archive-settings")).toBeVisible();
	return rendered;
}

describe("Sessions settings", () => {
	it("shows each configurable rule with its default, the child rule and days under their parent, and no row for always-on rules", async () => {
		await openSessionsSettings();

		await expect.element(toggle("Archive when pull request is merged")).toBeChecked();
		await expect.element(toggle("Archive inactive sessions")).toBeChecked();
		await expect.element(toggle("Keep sessions with a pull request")).not.toBeChecked();
		await expect.element(days()).toHaveValue(7);
		await expect
			.element(page.getByRole("switch", { name: "Archive when pull request is closed" }))
			.not.toBeInTheDocument();
		await expect
			.element(
				page.getByText(
					"Sessions whose pull request is closed without merging are archived automatically.",
				),
			)
			.not.toBeInTheDocument();
	});

	it("hides the child rule and days while their parent is off, and saves toggles and days once the edit is finished", async () => {
		const { main } = await openSessionsSettings();

		await toggle("Archive inactive sessions").click();
		await expect.element(toggle("Keep sessions with a pull request")).not.toBeInTheDocument();
		await expect.element(days()).not.toBeInTheDocument();
		await toggle("Archive inactive sessions").click();
		await toggle("Keep sessions with a pull request").click();
		await days().fill("400");
		await expect
			.element(page.getByText("Enter a whole number of days from 1 to 365."))
			.toBeVisible();
		expect(main.autoArchive().state.inactiveDays).toBe(7);
		await days().fill("14");
		await userEvent.keyboard("{Enter}");

		await expect
			.poll(() => main.autoArchive().state)
			.toEqual({
				rules: { [INACTIVE_AUTO_ARCHIVE_RULE]: true, "kilo.git/keep": true },
				inactiveDays: 14,
			});
	});
});
