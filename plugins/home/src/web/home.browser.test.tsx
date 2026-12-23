import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { KernelError } from "@kilo-desktop/kernel";

import type { Card, Run, SourceState } from "../contracts";
import { renderHome } from "../test/home-host";

const workspace: SourceState = {
	source: "slack",
	status: "complete",
	accountId: "team",
	label: "Example Co",
	scopes: ["search:read.im"],
};
const site: SourceState = {
	source: "jira",
	status: "complete",
	accountId: "acme",
	label: "team.atlassian.net",
	scopes: [],
};
const check: Run = {
	id: "check",
	agentId: "agent",
	startedAt: 1,
	sources: ["slack"],
	outcomes: [],
};
const handoff: Card = {
	id: "handoff",
	title: "Send the release handoff",
	why: "Support is waiting on the migration steps.",
	updatedAt: 10,
	score: 90,
	evidence: [
		{ source: "slack", url: "https://team.slack.com/archives/D123/p1234567890123456" },
		{ source: "jira", url: "https://team.atlassian.net/browse/APP-12" },
	],
};

it("discloses what goes to the model before either source can connect", async () => {
	const { command, methods, update } = await renderHome({ signedIn: false });
	await command("show");
	const slack = page.getByRole("button", { name: "Connect Slack" });
	const jira = page.getByRole("button", { name: "Connect Jira" });
	await expect.element(slack).toBeDisabled();
	await expect.element(jira).toBeDisabled();
	await expect.element(page.getByText(/Sign in to Kilo/)).toBeVisible();
	update({ signedIn: true });
	const consent = page.getByTestId("home-consent");
	await expect.element(consent.getByText("Example/model-v2")).toBeVisible();
	await expect.element(consent.filter({ hasText: "read-only" })).toBeVisible();
	await expect.element(consent.filter({ hasText: "while Kilo is running" })).toBeVisible();
	await expect.element(consent.filter({ hasText: "private channels" })).toBeVisible();
	await expect.element(consent.filter({ hasText: "one-to-one and group DMs" })).toBeVisible();
	await expect.element(slack).toBeEnabled();
	expect(methods.connect).not.toHaveBeenCalled();
	await jira.click();
	await expect
		.poll(() => methods.connect)
		.toHaveBeenCalledWith({ source: "jira" }, expect.anything());
	await slack.click();
	await expect
		.poll(() => methods.connect)
		.toHaveBeenCalledWith({ source: "slack" }, expect.anything());
});

it("moves connections into Customize as soon as one source is approved", async () => {
	const { command, update } = await renderHome();
	await command("show");
	const customize = page.getByRole("button", { name: "Customize" });
	const jira: SourceState = { source: "jira", status: "disconnected", scopes: [] };
	const connect = page.getByRole("button", { name: "Connect Jira" });
	update({ sources: [{ source: "slack", status: "authorizing", scopes: [] }, jira] });
	await expect.element(page.getByText(/Waiting for approval/)).toBeVisible();
	await expect.element(connect).toBeVisible();
	await expect.element(customize).not.toBeInTheDocument();
	update({ sources: [{ ...workspace, status: "checking" }, jira], runs: [check] });
	await expect.element(customize).toBeVisible();
	await expect.element(connect).not.toBeInTheDocument();
	await customize.click();
	const dialog = page.getByRole("dialog", { name: "Customize Home" });
	await expect.element(dialog.getByRole("button", { name: "Connect Jira" })).toBeVisible();
	await expect.element(dialog.getByRole("button", { name: "Disconnect Slack" })).toBeVisible();
	await userEvent.keyboard("{Escape}");
	await expect.element(customize).toHaveFocus();
	await customize.click();
	update({ sources: [{ source: "slack", status: "disconnected", scopes: [] }, jira], runs: [] });
	await expect.element(dialog).not.toBeInTheDocument();
	await expect.element(connect).toBeVisible();
});

it("shows per-source progress and recovers from failed checks without claiming an empty queue", async () => {
	const { command, methods, update } = await renderHome({
		sources: [
			{ ...workspace, status: "checking" },
			{ source: "jira", status: "authorizing", scopes: [] },
		],
		runs: [check],
	});
	await page.getByTestId("session-list-home").click();
	const slack = page.getByTestId("home-status-slack");
	const jira = page.getByTestId("home-status-jira");
	const customize = page.getByRole("button", { name: "Customize" });
	await customize.click();
	await expect.element(slack.getByText(/Checking/)).toBeVisible();
	await expect.element(jira.getByText(/Waiting for approval/)).toBeVisible();
	await userEvent.keyboard("{Escape}");
	await page.getByRole("button", { name: "Cancel check" }).click();
	await expect.poll(() => methods.cancel).toHaveBeenCalledOnce();
	update({
		sources: [
			{ ...workspace, status: "failed", message: "Agent unavailable" },
			{ source: "jira", status: "reconnect", scopes: [], message: "Access expired" },
		],
		runs: [{ ...check, finishedAt: 2, outcomes: [{ source: "slack", status: "failed" }] }],
	});
	await customize.click();
	await expect.element(slack.getByText("Agent unavailable")).toBeVisible();
	await expect.element(jira.getByText("Access expired")).toBeVisible();
	await expect.element(page.getByText(/No tasks found/)).not.toBeInTheDocument();
	await page.getByRole("button", { name: "Reconnect Jira" }).click();
	await expect
		.poll(() => methods.connect)
		.toHaveBeenCalledWith({ source: "jira" }, expect.anything());
	methods.refresh.mockRejectedValueOnce(new KernelError("UNAVAILABLE", "Kilo is offline"));
	await userEvent.keyboard("{Escape}");
	await page.getByRole("button", { name: "Check again" }).click();
	await expect.element(page.getByRole("alert")).toHaveTextContent("Kilo is offline");
	await command("refresh");
	expect(methods.refresh).toHaveBeenCalledTimes(2);
	update({
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 3, outcomes: [{ source: "slack", status: "complete" }] }],
	});
	await expect.element(page.getByText(/No tasks found/)).toBeVisible();
	await customize.click();
	await expect.element(slack.getByText("Example Co")).toBeVisible();
	await expect.element(slack.getByText(/Group DM search not granted/)).toBeVisible();
	await expect.element(jira.getByText("team.atlassian.net")).toBeVisible();
});

it("keeps clearing local check history separate from disconnecting a source", async () => {
	const { command, methods, update } = await renderHome({
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2, outcomes: [{ source: "slack", status: "complete" }] }],
	});
	await command("show");
	await page.getByRole("button", { name: "Customize" }).click();
	const clear = page.getByRole("button", { name: "Clear history" });
	await clear.click();
	const dialog = page.getByRole("alertdialog");
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	expect(methods.clear).not.toHaveBeenCalled();
	await clear.click();
	await dialog.getByRole("button", { name: "Clear history" }).click();
	await expect.poll(() => methods.clear).toHaveBeenCalledOnce();
	expect(methods.disconnect).not.toHaveBeenCalled();
	update({ runs: [] });
	await expect.element(clear).not.toBeInTheDocument();
	await expect.element(page.getByText(/No tasks found/)).not.toBeInTheDocument();
	await page.getByRole("button", { name: "Disconnect Slack" }).click();
	await dialog.getByRole("button", { name: "Disconnect Slack" }).click();
	await expect
		.poll(() => methods.disconnect)
		.toHaveBeenCalledWith({ source: "slack" }, expect.anything());
});

it("counts one task as evidence arrives from both sources and hands each original to the OS", async () => {
	const { update, openExternal } = await renderHome({
		sources: [workspace, { ...site, status: "checking" }],
		runs: [{ ...check, sources: ["jira"] }],
	});
	await page.getByTestId("session-list-home").click();
	update({ cards: [handoff] });
	await expect.element(page.getByTestId("session-list-home-count")).toHaveTextContent("1");
	await expect.element(page.getByRole("button", { name: handoff.title })).toBeVisible();
	const task = page.getByRole("article", { name: handoff.title });
	await expect.element(task.getByText(handoff.why)).toBeVisible();
	const trigger = task.getByRole("button", { name: "2 sources" });
	const sources = page.getByRole("dialog", { name: "Task sources" });
	await expect.element(page.getByRole("button", { name: /Slack thread/ })).not.toBeInTheDocument();
	await trigger.click();
	await expect.element(sources.getByText("team.slack.com")).toBeVisible();
	await sources.getByRole("button", { name: /Slack thread/ }).click();
	await expect
		.poll(() => openExternal)
		.toHaveBeenCalledWith("https://team.slack.com/archives/D123/p1234567890123456");
	update({
		sources: [{ ...workspace, status: "failed" }, site],
		runs: [{ ...check, finishedAt: 11 }],
	});
	await expect.element(page.getByText(/Saved tasks may be out of date/)).toBeVisible();
	openExternal.mockReturnValueOnce(false);
	await sources.getByRole("button", { name: /Jira APP-12/ }).click();
	await expect
		.poll(() => openExternal)
		.toHaveBeenCalledWith("https://team.atlassian.net/browse/APP-12");
	await expect.element(sources.getByRole("alert")).toBeVisible();
	await userEvent.keyboard("{Escape}");
	await expect.element(trigger).toHaveFocus();
});

it("syncs the selected task with keyboard and scroll position, including after leaving Home", async () => {
	const cards = [
		"Prepare the handoff",
		"Review the migration",
		"Confirm ownership",
		"Schedule a review",
		"Update the changelog",
		"Send the release notes",
	].map((title, index) => ({ ...handoff, id: `task-${index}`, title }));
	const { command } = await renderHome({
		cards,
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await page.viewport(1280, 540);
	await command("show");
	const first = page.getByRole("button", { name: "Prepare the handoff" });
	const last = page.getByRole("button", { name: "Send the release notes" });
	const stack = page.getByRole("region", { name: "Evidence" });
	await expect.element(stack).toBeVisible();
	expect(document.documentElement.scrollHeight).toBe(document.documentElement.clientHeight);
	await first.click();
	await userEvent.keyboard("{ArrowDown}");
	await expect.element(page.getByRole("button", { name: "Review the migration" })).toHaveFocus();
	await userEvent.keyboard("{End}{Enter}");
	await expect.element(last).toHaveAttribute("aria-current", "true");
	await expect.poll(() => stack.element().scrollTop).toBeGreaterThan(0);
	await page.getByTestId("session-list-saved").click();
	await expect.element(stack).not.toBeInTheDocument();
	await page.getByTestId("session-list-home").click();
	await expect.element(last).toHaveAttribute("aria-current", "true");
	await expect.poll(() => stack.element().scrollTop).toBeGreaterThan(0);
	stack.element().scrollTop = 0;
	await expect.element(first).toHaveAttribute("aria-current", "true");
});

it("expands one task inline at a time when the work area is narrow", async () => {
	await page.viewport(760, 680);
	const issue = {
		...handoff,
		id: "issue",
		title: "Review the rollout",
		why: "Access was restored.",
	};
	const { command } = await renderHome({
		cards: [handoff, issue],
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	const first = page.getByRole("button", { name: handoff.title });
	const second = page.getByRole("button", { name: issue.title });
	await expect.element(first).toHaveAttribute("aria-expanded", "true");
	await page.getByRole("button", { name: "2 sources" }).click();
	await expect.element(page.getByRole("dialog", { name: "Task sources" })).toBeVisible();
	await userEvent.keyboard("{Escape}");
	await second.click();
	await expect.element(first).toHaveAttribute("aria-expanded", "false");
	await expect.element(page.getByText(handoff.why)).not.toBeInTheDocument();
	await expect.element(page.getByText(issue.why)).toBeVisible();
	await second.click();
	await expect.element(page.getByRole("article")).not.toBeInTheDocument();
});

it("publishes new results without moving a row under the pointer and removes withdrawn evidence immediately", async () => {
	const issue: Card = {
		...handoff,
		id: "issue",
		score: 98,
		title: "Resolve the outage",
		evidence: [{ source: "jira", url: "https://team.atlassian.net/browse/APP-15" }],
	};
	const { command, update } = await renderHome({
		cards: [handoff],
		sources: [workspace, { ...site, status: "checking" }],
		runs: [check],
	});
	await command("show");
	const list = page.getByRole("list", { name: "Tasks" });
	const first = list.getByRole("button").first();
	await first.hover();
	update({ cards: [issue, handoff] });
	await expect.element(page.getByRole("article", { name: issue.title })).toBeVisible();
	await expect.element(first).toHaveTextContent(handoff.title);
	await page.getByRole("button", { name: "1 update" }).click();
	await expect.element(first).toHaveTextContent(issue.title);
	update({ cards: [issue], sources: [{ source: "slack", status: "reconnect", scopes: [] }, site] });
	await expect.element(page.getByRole("article", { name: handoff.title })).not.toBeInTheDocument();
});
