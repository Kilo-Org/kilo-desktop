import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { KernelError } from "@kilo-desktop/kernel";

import type { Card, Run, SourceState } from "../contracts";
import { renderActivity } from "../test/activity-host";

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
	action: "Draft handoff",
	workspaceId: null,
	updatedAt: 10,
	score: 90,
	evidence: [
		{ source: "slack", url: "https://team.slack.com/archives/D123/p1234567890123456" },
		{ source: "jira", url: "https://team.atlassian.net/browse/APP-12" },
	],
};

it("requires sign-in before any source can connect", async () => {
	const { methods, update } = await renderActivity({ signedIn: false });
	await page.getByRole("button", { name: "Activity" }).click();
	await expect
		.element(page.getByRole("heading", { name: "Let Kilo find tasks for you" }))
		.toBeVisible();
	const slack = page.getByRole("button", { name: "Connect Slack" });
	const jira = page.getByRole("button", { name: "Connect Jira" });
	await expect.element(slack).toBeDisabled();
	await expect.element(jira).toBeDisabled();
	await expect.element(page.getByText(/Sign in to Kilo/)).toBeVisible();
	update({ signedIn: true });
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
	const { command, update } = await renderActivity();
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
	const dialog = page.getByRole("dialog", { name: "Customize Activity" });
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
	const { command, methods, update } = await renderActivity({
		sources: [
			{ ...workspace, status: "checking" },
			{ source: "jira", status: "authorizing", scopes: [] },
		],
		runs: [check],
	});
	await page.getByTestId("session-list-activity").click();
	const slack = page.getByTestId("activity-status-slack");
	const jira = page.getByTestId("activity-status-jira");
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
	const { command, methods, update } = await renderActivity({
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

it("counts one task as evidence arrives from both sources and hands the original to the OS", async () => {
	const { update, openExternal } = await renderActivity({
		sources: [workspace, { ...site, status: "checking" }],
		runs: [{ ...check, sources: ["jira"] }],
	});
	await page.getByTestId("session-list-activity").click();
	update({ cards: [handoff] });
	await expect.element(page.getByTestId("session-list-activity-count")).toHaveTextContent("1");
	await page.getByRole("button", { name: handoff.title }).click();
	const task = page.getByRole("article", { name: handoff.title });
	await expect.element(page.getByText(handoff.why)).toBeVisible();
	await expect.element(task.getByRole("button", { name: "Open APP-12" })).toBeVisible();
	await task.getByRole("button", { name: "Open thread" }).click();
	await expect
		.poll(() => openExternal)
		.toHaveBeenCalledWith("https://team.slack.com/archives/D123/p1234567890123456");
	update({
		sources: [{ ...workspace, status: "failed" }, site],
		runs: [{ ...check, finishedAt: 11 }],
	});
	await expect.element(page.getByText(/Saved tasks may be out of date/)).toBeVisible();
	update({ cards: [{ ...handoff, evidence: handoff.evidence.slice(1) }] });
	openExternal.mockReturnValueOnce(false);
	await task.getByRole("button", { name: "Open APP-12" }).click();
	await expect
		.poll(() => openExternal)
		.toHaveBeenCalledWith("https://team.atlassian.net/browse/APP-12");
	await expect.element(task.getByRole("alert")).toBeVisible();
});

it("navigates the feed by keyboard and remembers the expanded task on return", async () => {
	const cards = [
		"Prepare the handoff",
		"Review the migration",
		"Confirm ownership",
		"Schedule a review",
		"Update the changelog",
		"Send the release notes",
	].map((title, index) => ({ ...handoff, id: `task-${index}`, title }));
	const { command } = await renderActivity({
		cards,
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await page.viewport(1280, 540);
	await command("show");
	const first = page.getByRole("button", { name: "Prepare the handoff" });
	const last = page.getByRole("button", { name: "Send the release notes" });
	const details = page.getByRole("article");
	await expect.element(first).toHaveAttribute("aria-expanded", "false");
	await expect.element(details).not.toBeInTheDocument();
	expect(document.documentElement.scrollHeight).toBe(document.documentElement.clientHeight);
	await page.getByRole("button", { name: "Review the migration" }).click();
	await expect.element(details).toHaveAccessibleName("Review the migration");
	await userEvent.keyboard("{ArrowDown}");
	await expect.element(page.getByRole("button", { name: "Confirm ownership" })).toHaveFocus();
	await userEvent.keyboard("{End}{Enter}");
	await expect.element(last).toHaveAttribute("aria-expanded", "true");
	await expect.element(details).toHaveAccessibleName("Send the release notes");
	await page.getByTestId("session-list-saved").click();
	await expect.element(details).not.toBeInTheDocument();
	await page.getByTestId("session-list-activity").click();
	await expect.element(last).toHaveAttribute("aria-expanded", "true");
	await expect.element(details).toHaveAccessibleName("Send the release notes");
	await last.click();
	await page.getByTestId("session-list-saved").click();
	await page.getByTestId("session-list-activity").click();
	await expect.element(last).toHaveAttribute("aria-expanded", "false");
});

it.each([1280, 760])("expands one task inline at a time at %i px", async (width) => {
	await page.viewport(width, 680);
	const issue = {
		...handoff,
		id: "issue",
		title: "Review the rollout",
		why: "Access was restored.",
	};
	const { command } = await renderActivity({
		cards: [handoff, issue],
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	const first = page.getByRole("button", { name: handoff.title });
	const second = page.getByRole("button", { name: issue.title });
	await expect.element(page.getByText(handoff.why)).not.toBeInTheDocument();
	await first.click();
	await expect.element(page.getByText(handoff.why)).toBeVisible();
	await expect.element(first).toHaveAttribute("aria-expanded", "true");
	await second.click();
	await expect.element(first).toHaveAttribute("aria-expanded", "false");
	const row = page.getByRole("listitem").filter({ has: second });
	await expect.element(row.getByRole("article")).toHaveAccessibleName(issue.title);
	await expect.element(row.getByRole("article").getByText(issue.why)).toBeVisible();
	await second.click();
	await expect.element(page.getByRole("article")).not.toBeInTheDocument();
});

it("starts a session from the task's own action", async () => {
	const { command, startChat } = await renderActivity({
		cards: [handoff],
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	await page.getByRole("button", { name: handoff.title }).click();
	const start = page
		.getByRole("article", { name: handoff.title })
		.getByRole("button", { name: "Draft handoff" });
	startChat.mockRejectedValueOnce(new Error("offline"));
	await start.click();
	await expect
		.element(page.getByRole("alert"))
		.toHaveTextContent("Could not start a session. Try again.");
	await start.click();
	await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
	await expect.poll(() => startChat).toHaveBeenCalledTimes(2);
	const { text, workspaceId } = startChat.mock.lastCall![0];
	expect(workspaceId).toBeNull();
	for (const part of [handoff.title, handoff.why, ...handoff.evidence.map(({ url }) => url)])
		expect(text).toContain(part);
});

it("starts in the suggested workspace unless the person picks another or none", async () => {
	const review = { ...handoff, action: "Review PR", workspaceId: "Example App" };
	const { command, methods, startChat, update } = await renderActivity({
		cards: [review],
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	methods.setWorkspace.mockImplementation(({ workspaceId }) =>
		update({ cards: [{ ...review, workspaceId }] }),
	);
	await command("show");
	const row = page.getByRole("button", { name: review.title });
	await expect.element(row).toHaveAccessibleDescription("Example App");
	await row.click();
	const task = page.getByRole("article", { name: handoff.title });
	const choose = task.getByRole("button", { name: "Choose workspace" });
	await task.getByRole("button", { name: "Review PR in Example App" }).click();
	await expect.poll(() => startChat.mock.lastCall?.[0].workspaceId).toBe("Example App");
	await choose.click();
	await page.getByRole("menuitemradio", { name: "Website" }).click();
	await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
	expect(startChat).toHaveBeenCalledOnce();
	await task.getByRole("button", { name: "Review PR in Website" }).click();
	await expect.poll(() => startChat.mock.lastCall?.[0].workspaceId).toBe("Website");
	await choose.click();
	await page.getByRole("menuitemradio", { name: "No workspace" }).click();
	await task.getByRole("button", { name: "Review PR", exact: true }).click();
	await expect.poll(() => startChat.mock.lastCall?.[0].workspaceId).toBeNull();
});

it("treats a removed workspace as none and hides the choice when there is nothing to choose", async () => {
	const { command } = await renderActivity(
		{
			cards: [{ ...handoff, workspaceId: "Removed" }],
			sources: [workspace, site],
			runs: [{ ...check, finishedAt: 2 }],
		},
		{ workspaces: [] },
	);
	await command("show");
	await page.getByRole("button", { name: handoff.title }).click();
	await expect
		.element(page.getByRole("button", { name: "Draft handoff", exact: true }))
		.toBeVisible();
	await expect
		.element(page.getByRole("button", { name: "Choose workspace" }))
		.not.toBeInTheDocument();
});

const message = {
	url: handoff.evidence[0]!.url,
	conversation: "team-desktop",
	direct: false,
	author: "Ada Li",
	text: "<@U1|Josh> can you review *both* PRs &amp; merge? <https://example.com/pr/1|PR 1>",
};

it("expands the original Slack message", async () => {
	const { command, openExternal, startChat } = await renderActivity({
		cards: [{ ...handoff, why: "", message }],
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	const row = page.getByRole("button", { name: handoff.title });
	await row.click();
	const task = page.getByRole("article", { name: handoff.title });
	await expect.element(task.getByText("team-desktop", { exact: true })).toBeVisible();
	await expect.element(task.getByText("Ada Li", { exact: true })).toBeVisible();
	await expect
		.element(task.getByRole("blockquote"))
		.toHaveTextContent("@Josh can you review both PRs & merge? PR 1");
	await task.getByRole("button", { name: "Open thread" }).click();
	await expect.poll(() => openExternal.mock.lastCall?.[0]).toBe(message.url);
	await task.getByRole("button", { name: "Draft handoff" }).click();
	await expect
		.poll(() => startChat.mock.lastCall?.[0].text)
		.toContain("> @Josh can you review both PRs & merge? PR 1");
	expect(startChat.mock.lastCall![0].text).not.toContain("Context, written to me");
});

it("shows the original issue and keeps both sources accessible on a linked task", async () => {
	const issue = {
		summary: "Restore the export menu",
		status: "In progress",
		priority: "High",
		assignee: "Ada Li",
		description: "Export is missing from the file menu.",
	};
	const url = "https://team.atlassian.net/browse/APP-12";
	const { command, openExternal } = await renderActivity({
		cards: [
			{
				...handoff,
				message,
				evidence: [...handoff.evidence.slice(0, 1), { source: "jira", url, issue }],
			},
		],
		sources: [workspace, site],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	await page.getByRole("button", { name: handoff.title }).click();
	const task = page.getByRole("article", { name: handoff.title });
	const preview = task.getByRole("figure", { name: "APP-12" });
	for (const value of Object.values(issue))
		await expect.element(preview.getByText(value, { exact: false })).toBeVisible();
	await expect.element(task.getByText(message.conversation)).toBeVisible();
	await expect.element(task.getByRole("button", { name: "Open thread" })).toBeVisible();
	await task.getByRole("button", { name: "Open APP-12" }).click();
	await expect.poll(() => openExternal.mock.lastCall?.[0]).toBe(url);
});

it("offers no session without the chat plugin", async () => {
	const { command } = await renderActivity(
		{ cards: [handoff], sources: [workspace, site], runs: [{ ...check, finishedAt: 2 }] },
		{ chat: false },
	);
	await command("show");
	await page.getByRole("button", { name: handoff.title }).click();
	await expect.element(page.getByRole("article", { name: handoff.title })).toBeVisible();
	await expect.element(page.getByRole("button", { name: "Draft handoff" })).not.toBeInTheDocument();
});

it("publishes new results without moving a row under the pointer and removes withdrawn evidence immediately", async () => {
	const issue: Card = {
		...handoff,
		id: "issue",
		score: 98,
		title: "Resolve the outage",
		evidence: [{ source: "jira", url: "https://team.atlassian.net/browse/APP-15" }],
	};
	const { command, update } = await renderActivity({
		cards: [handoff],
		sources: [workspace, { ...site, status: "checking" }],
		runs: [check],
	});
	await command("show");
	const list = page.getByRole("list", { name: "Tasks" });
	const first = list.getByRole("button").first();
	await first.click();
	update({ cards: [issue, handoff] });
	await expect.element(list.getByRole("button", { name: issue.title })).toBeVisible();
	await expect.element(page.getByRole("article")).toHaveAccessibleName(handoff.title);
	await expect.element(first).toHaveAccessibleName(handoff.title);
	await page.getByRole("button", { name: "1 update" }).click();
	await expect.element(first).toHaveAccessibleName(issue.title);
	await expect.element(page.getByRole("article")).toHaveAccessibleName(issue.title);
	await list.getByRole("button", { name: handoff.title }).click();
	update({ cards: [issue], sources: [{ source: "slack", status: "reconnect", scopes: [] }, site] });
	await expect.element(page.getByRole("article")).not.toBeInTheDocument();
	await expect.element(first).toHaveAccessibleName(issue.title);
});

it("connects GitHub without sending the person to a browser", async () => {
	const { command, methods, update } = await renderActivity();
	await command("show");
	await page.getByRole("button", { name: "Connect GitHub" }).click();
	await expect
		.poll(() => methods.connect)
		.toHaveBeenCalledWith({ source: "github" }, expect.anything());
	update({
		sources: [workspace, site, { source: "github", status: "authorizing", scopes: [] }],
	});
	await expect.element(page.getByText("Connecting to GitHub...")).toBeVisible();
	update({
		sources: [workspace, site, { ...site, source: "github", label: "ada" }],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await expect.element(page.getByText("No tasks found in Slack, Jira, and GitHub.")).toBeVisible();
});

it("shows the pull request behind a task and opens it", async () => {
	const url = "https://github.com/acme/app/pull/12";
	const { command, openExternal, startChat } = await renderActivity({
		cards: [
			{
				...handoff,
				evidence: [
					{
						source: "github",
						url,
						item: {
							kind: "pull-request",
							repository: "acme/app",
							number: 12,
							title: "Add the export menu",
							state: "open",
							author: "grace",
							description: "Adds export to the file menu.",
							review: "changes-requested",
							checks: "failing",
						},
					},
				],
			},
		],
		sources: [{ ...site, source: "github", label: "ada" }],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	await page.getByRole("button", { name: handoff.title }).click();
	const task = page.getByRole("article", { name: handoff.title });
	const preview = task.getByRole("figure", { name: "acme/app#12" });
	for (const text of [
		"Add the export menu",
		"Adds export to the file menu.",
		"Open",
		"Changes requested",
		"Checks failed",
	])
		await expect.element(preview.getByText(text, { exact: true })).toBeVisible();
	await expect.element(preview.getByText("Author: grace")).toBeVisible();
	await task.getByRole("button", { name: "Open #12" }).click();
	await expect.poll(() => openExternal.mock.lastCall?.[0]).toBe(url);
	await task.getByRole("button", { name: handoff.action }).click();
	await expect.poll(() => startChat.mock.lastCall?.[0].text).toContain(url);
});

it("lists everything a grouped task covers and opens each original", async () => {
	const url = (number: number) => `https://github.com/acme/app/pull/${number}`;
	const item = {
		kind: "pull-request" as const,
		repository: "acme/app",
		number: 12,
		title: "Add export",
		state: "open" as const,
	};
	const { command, openExternal } = await renderActivity({
		cards: [
			{
				...handoff,
				evidence: [
					{ source: "github", url: url(12), item },
					{ source: "github", url: url(13) },
					{
						source: "jira",
						url: "https://team.atlassian.net/browse/APP-7",
						issue: { summary: "Export is missing", status: "New" },
					},
				],
			},
		],
		sources: [{ ...site, source: "github", label: "ada" }],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	await page.getByRole("button", { name: handoff.title }).click();
	const items = page.getByRole("list", { name: "Items in this task" });
	await expect.element(items.getByRole("link", { name: "Add export" })).toBeVisible();
	await expect.element(items.getByText("APP-7")).toBeVisible();
	await items.getByRole("link", { name: "acme/app#13" }).click();
	await expect.poll(() => openExternal.mock.lastCall?.[0]).toBe(url(13));
	await items.getByRole("link", { name: "Export is missing" }).click();
	await expect
		.poll(() => openExternal.mock.lastCall?.[0])
		.toBe("https://team.atlassian.net/browse/APP-7");
});

it.each(["github", "jira"] as const)(
	"formats the Markdown in a %s description and opens its links outside the app",
	async (source) => {
		const description = [
			"## Problem",
			"Uses **bold**, `code` and [a guide](https://example.com/guide).",
			"- [local](docs/notes.md)",
			"![Screenshot of the menu](https://example.com/menu.png)",
			"<script>window.unsafe = true</script>",
		].join("\n\n");
		const evidence =
			source === "jira"
				? {
						source,
						url: "https://team.atlassian.net/browse/APP-12",
						issue: { summary: "Add export", description },
					}
				: {
						source,
						url: "https://github.com/acme/app/pull/12",
						item: {
							kind: "pull-request" as const,
							repository: "acme/app",
							number: 12,
							title: "Add export",
							state: "open" as const,
							description,
						},
					};
		const { command, openExternal } = await renderActivity({
			cards: [{ ...handoff, evidence: [evidence] }],
			sources: [{ ...site, source }],
			runs: [{ ...check, finishedAt: 2 }],
		});
		await command("show");
		await page.getByRole("button", { name: handoff.title }).click();
		const preview = page.getByRole("figure");
		await expect.element(preview.getByRole("heading", { name: "Problem" })).toBeVisible();
		await expect.element(preview.getByText("bold", { exact: true })).toBeVisible();
		await expect.element(preview.getByText("Screenshot of the menu")).toBeInTheDocument();
		expect(preview.element().textContent).not.toMatch(/##|\*\*|`|\]\(|unsafe/);
		expect(preview.element().querySelector("img, script")).toBeNull();
		await expect.element(preview.getByRole("link")).toHaveTextContent("a guide");
		await preview.getByRole("link", { name: "a guide" }).click();
		await expect.poll(() => openExternal.mock.lastCall?.[0]).toBe("https://example.com/guide");
	},
);

it("shows each unique source once and lines up rows with any number of them", async () => {
	const githubOnly: Card = {
		...handoff,
		id: "github-only",
		title: "Review both pull requests",
		evidence: [
			{ source: "github", url: "https://github.com/acme/app/pull/10" },
			{ source: "github", url: "https://github.com/acme/app/pull/11" },
		],
	};
	const allThree: Card = {
		...handoff,
		id: "all-three",
		title: "Coordinate the release fix",
		message,
		evidence: [
			{ source: "github", url: "https://github.com/acme/app/pull/12" },
			{ source: "jira", url: "https://team.atlassian.net/browse/APP-12" },
		],
	};
	const { command, update } = await renderActivity({
		cards: [githubOnly, handoff, allThree],
		sources: [workspace, site, { ...site, source: "github", label: "ada" }],
		runs: [{ ...check, finishedAt: 2 }],
	});
	await command("show");
	await expect.element(page.getByTestId("activity-item-github-only")).toBeVisible();
	const sourcesFor = (id: string) => {
		const row = page.getByTestId(`activity-item-${id}`).element().closest("li")!;
		const group = row.querySelector('[data-slot="avatar-group"]');
		const avatars = group ? [...group.querySelectorAll('[data-slot="avatar"]')] : [];
		return avatars.map((avatar) =>
			avatar.querySelector("[data-source]")?.getAttribute("data-source"),
		);
	};
	expect(sourcesFor("github-only")).toEqual(["github"]);
	expect(sourcesFor("handoff")).toEqual(["slack", "jira"]);
	expect(sourcesFor("all-three")).toEqual(["slack", "github", "jira"]);

	const marksRight = (id: string) => {
		const group = page.getByTestId(`activity-item-${id}`).element().closest("li")!;
		return group.querySelector('[data-slot="avatar-group"]')!.getBoundingClientRect().right;
	};
	expect(marksRight("github-only")).toBe(marksRight("all-three"));

	const row = page.getByRole("listitem").filter({ hasText: githubOnly.title });
	const opacityOf = (element: Element) => getComputedStyle(element).opacity;
	const marks = () => opacityOf(row.element().querySelector('[data-slot="avatar-group"]')!);
	const snooze = () =>
		opacityOf(page.getByTestId("activity-snooze-github-only").element().parentElement!);
	await page.getByTestId("activity-add-task").hover();
	await expect.poll(() => [marks(), snooze()]).toEqual(["1", "0"]);
	await row.hover();
	await expect.poll(() => [marks(), snooze()]).toEqual(["0", "1"]);

	const titleLeft = (title: string) =>
		Math.round(page.getByText(title, { exact: true }).element().getBoundingClientRect().left);
	expect(titleLeft(githubOnly.title)).toBe(titleLeft(handoff.title));
	expect(titleLeft(handoff.title)).toBe(titleLeft(allThree.title));
	const addTask = page.getByTestId("activity-add-task").element();
	const label = document.createRange();
	label.selectNodeContents(addTask.lastChild!);
	expect(Math.round(label.getBoundingClientRect().left)).toBe(titleLeft(allThree.title));

	const checkbox = page.getByTestId("activity-done-all-three").element().getBoundingClientRect();
	const circle = addTask.querySelector('[data-slot="add-mark"]')!.getBoundingClientRect();
	expect(circle.left).toBe(checkbox.left);
	expect(circle.width).toBe(checkbox.width);

	await page.getByRole("button", { name: allThree.title }).click();
	const detailsLeft = page
		.getByRole("article", { name: allThree.title })
		.element()
		.getBoundingClientRect().left;
	expect(Math.abs(detailsLeft - titleLeft(allThree.title))).toBeLessThanOrEqual(1);

	update({ cards: [{ ...handoff, evidence: handoff.evidence.slice(1) }] });
	await expect.poll(() => sourcesFor("handoff")).toEqual(["jira"]);
});
