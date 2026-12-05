import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { CleanupSection, SESSION_CLEANUP_FLAG } from "@kilo-desktop/plugin-work-sessions/contracts";

import { WorktreeCleanup } from "../../contracts";
import { bootGitHost } from "../../test/git-host";

function WorktreesCleanupHost() {
	const sections = useExtensions(CleanupSection).filter(
		(section) => section.implementation !== undefined,
	);
	return (
		<div>
			{sections.map((section) => (
				<section key={section.key} data-qa-id={`section-${section.key}`}>
					<h2>{section.metadata.title}</h2>
					<RenderContribution contribution={section} />
				</section>
			))}
		</div>
	);
}

const mergedSwitch = () => page.getByTestId("worktree-cleanup-delete-merged");
const inactiveSwitch = () => page.getByTestId("worktree-cleanup-delete-inactive");
const inactiveDays = () => page.getByTestId("worktree-cleanup-inactive-days");
const archivedSwitch = () => page.getByTestId("worktree-cleanup-delete-archived");
const archivedDays = () => page.getByTestId("worktree-cleanup-archived-days");
const onSessionDeleteSwitch = () => page.getByTestId("worktree-cleanup-delete-on-session-delete");

describe("Settings → Cleanup → Worktrees", () => {
	it("hides the Worktrees section when the session-cleanup flag is off", async () => {
		const host = await bootGitHost({ desktop: true });
		host.render(<WorktreesCleanupHost />);

		await expect.element(page.getByTestId("worktree-cleanup-settings")).not.toBeInTheDocument();
	});

	it("shows the Worktrees section on desktop with all rules off by default", async () => {
		const host = await bootGitHost({ desktop: true, flags: { [SESSION_CLEANUP_FLAG]: true } });
		host.render(<WorktreesCleanupHost />);

		await expect.element(page.getByText("Worktrees", { exact: true })).toBeVisible();
		await expect.element(page.getByTestId("worktree-cleanup-settings")).toBeVisible();
		await expect.element(mergedSwitch()).not.toBeChecked();
		await expect.element(inactiveSwitch()).not.toBeChecked();
		await expect.element(archivedSwitch()).not.toBeChecked();
		await expect.element(onSessionDeleteSwitch()).not.toBeChecked();
		await expect.element(inactiveDays()).not.toBeInTheDocument();
		await expect.element(archivedDays()).not.toBeInTheDocument();
		for (const key of [
			"kilo.git/worktree-delete-merged",
			"kilo.git/worktree-delete-on-session-delete",
			"kilo.git/worktree-delete-archived",
			"kilo.git/worktree-delete-inactive",
		]) {
			expect(document.querySelector(`[data-setting="${CSS.escape(key)}"]`)).not.toBeNull();
		}
	});

	it("toggles each rule and saves valid inactive and archived day thresholds after confirmation", async () => {
		const host = await bootGitHost({ desktop: true, flags: { [SESSION_CLEANUP_FLAG]: true } });
		host.render(<WorktreesCleanupHost />);

		await mergedSwitch().click();
		await expect.element(page.getByTestId("worktree-cleanup-delete-confirm")).toBeVisible();
		await page.getByTestId("worktree-cleanup-delete-accept").click();
		await expect.element(mergedSwitch()).toBeChecked();

		await inactiveSwitch().click();
		await expect.element(inactiveDays()).toBeVisible();
		await expect.element(inactiveDays()).toHaveValue(7);
		await inactiveDays().fill("0");
		await userEvent.keyboard("{Enter}");
		await expect
			.element(page.getByText("Enter a whole number of days from 1 to 365."))
			.toBeVisible();
		await inactiveDays().fill("14");
		await page.getByTestId("worktree-cleanup-delete-inactive-save").click();
		await expect.element(page.getByTestId("worktree-cleanup-delete-confirm")).toBeVisible();
		await page.getByTestId("worktree-cleanup-delete-accept").click();

		await archivedSwitch().click();
		await expect.element(archivedDays()).toBeVisible();
		await expect.element(archivedDays()).toHaveValue(7);
		await archivedDays().fill("0");
		await userEvent.keyboard("{Enter}");
		await expect.element(page.getByTestId("worktree-cleanup-delete-confirm")).toBeVisible();
		await page.getByTestId("worktree-cleanup-delete-accept").click();

		await onSessionDeleteSwitch().click();
		await expect.element(onSessionDeleteSwitch()).toBeChecked();

		await expect
			.poll(() => host.main.kernelSdk.domainObjects.get(WorktreeCleanup)!.getState())
			.toEqual({
				deleteMerged: true,
				deleteInactive: true,
				inactiveDays: 14,
				deleteArchived: true,
				archivedDays: 0,
				deleteOnSessionDelete: true,
			});
	});

	it("never commits retention drafts on blur and cancels cleanly via Cancel, Escape, or confirmation cancel", async () => {
		const host = await bootGitHost({ desktop: true, flags: { [SESSION_CLEANUP_FLAG]: true } });
		host.render(<WorktreesCleanupHost />);

		await inactiveSwitch().click();
		await expect.element(inactiveDays()).toBeVisible();

		// Clicking away never auto-commits the draft.
		await page.getByText("Worktrees", { exact: true }).click();
		expect(host.main.kernelSdk.domainObjects.get(WorktreeCleanup)!.getState().deleteInactive).toBe(
			false,
		);
		await expect.element(inactiveDays()).toBeVisible();

		// Clicking Save opens confirmation; cancelling keeps the draft uncommitted.
		await page.getByTestId("worktree-cleanup-delete-inactive-save").click();
		await expect.element(page.getByTestId("worktree-cleanup-delete-confirm")).toBeVisible();
		await page.getByTestId("worktree-cleanup-delete-cancel").click();
		expect(host.main.kernelSdk.domainObjects.get(WorktreeCleanup)!.getState().deleteInactive).toBe(
			false,
		);

		// Clicking Cancel discards the draft.
		await page.getByTestId("worktree-cleanup-delete-inactive-cancel").click();
		await expect.element(inactiveDays()).not.toBeInTheDocument();

		// Pressing Escape also cancels the draft without persisting.
		await archivedSwitch().click();
		await expect.element(archivedDays()).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect.element(archivedDays()).not.toBeInTheDocument();
		expect(host.main.kernelSdk.domainObjects.get(WorktreeCleanup)!.getState().deleteArchived).toBe(
			false,
		);

		// Cancelling confirmation on Delete merged worktrees leaves it off.
		await mergedSwitch().click();
		await expect.element(page.getByTestId("worktree-cleanup-delete-confirm")).toBeVisible();
		await page.getByTestId("worktree-cleanup-delete-cancel").click();
		expect(host.main.kernelSdk.domainObjects.get(WorktreeCleanup)!.getState().deleteMerged).toBe(
			false,
		);
	});
});
