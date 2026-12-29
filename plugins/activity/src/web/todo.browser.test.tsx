import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { chat, NOW, workSession } from "@kilo-desktop/plugin-work-sessions/testing";

import type { Card } from "../contracts";
import { renderActivity } from "../test/activity-host";

const task = (id: string, title: string, patch: Partial<Card> = {}): Card => ({
	id,
	title,
	why: "",
	action: "Start session",
	workspaceId: null,
	score: 100,
	evidence: [],
	updatedAt: NOW,
	manual: true,
	...patch,
});
const openTab = (name: string) => page.getByRole("tab", { name }).click();
const row = (title: string) =>
	page
		.getByRole("listitem")
		.filter({ has: page.getByRole("button", { name: title, exact: true }) });
const file = (name: string, type: string, size = 4) =>
	new File([new Uint8Array(size)], name, { type });

it("adds tasks in place, one after another, with notes, files and a workspace", async () => {
	const { command, methods, update } = await renderActivity();
	methods.addTask.mockImplementation(({ title }) => {
		update({ cards: [task("new", title)] });
		return { id: "new" };
	});
	await command("show");
	await page.getByRole("button", { name: "Add a task" }).click();
	const editor = page.getByRole("form", { name: "New task" });
	const title = editor.getByLabelText("Title");
	await expect.element(title).toHaveFocus();
	await expect.element(editor.getByRole("button", { name: "Add task" })).toBeDisabled();
	await title.fill("Plan the offsite");
	await editor.getByLabelText("Notes").fill("Ask Ada");
	await editor
		.getByTestId("activity-task-files")
		.upload([file("menu.png", "image/png"), file("draft.txt", "text/plain")]);
	await editor.getByRole("button", { name: "Remove draft.txt" }).click();
	await editor.getByRole("button", { name: "Workspace: Website" }).click();
	await page.getByRole("menuitemradio", { name: "Example App" }).click();
	await editor.getByRole("button", { name: "Add task" }).click();
	await expect
		.poll(() => methods.addTask.mock.lastCall?.[0])
		.toEqual({
			title: "Plan the offsite",
			note: "Ask Ada",
			workspaceId: "Example App",
			attachments: [{ name: "menu.png", mime: "image/png", data: "AAAAAA==" }],
		});
	await expect.element(row("Plan the offsite")).toBeVisible();
	await expect.element(title).toHaveValue("");
	await expect.element(title).toHaveFocus();
	await userEvent.keyboard("{Escape}");
	await expect.element(editor).not.toBeInTheDocument();
});

it("keeps what was typed when a file is too large or saving fails", async () => {
	const { command, methods } = await renderActivity();
	methods.addTask.mockRejectedValueOnce(new Error("disk full"));
	await command("show");
	await page.getByRole("button", { name: "Add a task" }).click();
	const editor = page.getByRole("form", { name: "New task" });
	await editor.getByLabelText("Title").fill("Plan the offsite");
	await editor
		.getByTestId("activity-task-files")
		.upload(file("video.mov", "video/quicktime", 20 * 1024 * 1024 + 1));
	await expect
		.element(editor.getByRole("alert").getByText("video.mov is larger than 20 MB."))
		.toBeVisible();
	await editor.getByLabelText("Title").click();
	await userEvent.keyboard("{Enter}");
	await expect
		.element(editor.getByRole("alert").getByText("Could not add the task. Try again."))
		.toBeVisible();
	await expect.element(editor.getByLabelText("Title")).toHaveValue("Plan the offsite");
	await userEvent.keyboard("{Escape}");
	await expect.element(editor).toBeVisible();
});

it("starts a session with the task's own words and files, and records it", async () => {
	const { command, methods, startChat } = await renderActivity({
		cards: [
			task("t1", "Plan the offsite", {
				note: "Ask Ada",
				attachments: [
					{ id: "a1", name: "menu.png", mime: "image/png", size: 4 },
					{ id: "a2", name: "plan.pdf", mime: "application/pdf", size: 3_000_000 },
				],
			}),
		],
	});
	await command("show");
	await page.getByRole("button", { name: "Plan the offsite" }).click();
	await page.getByRole("button", { name: /plan\.pdf/ }).click();
	await expect
		.poll(() => methods.revealAttachment.mock.lastCall?.[0])
		.toEqual({ id: "t1", attachmentId: "a2" });
	await page.getByRole("button", { name: /menu\.png/ }).click();
	await expect.element(page.getByRole("img", { name: "menu.png" })).toBeVisible();
	await userEvent.keyboard("{Escape}");
	await page.getByTestId("activity-start-t1").click();
	await expect
		.poll(() => methods.startTask.mock.lastCall?.[0])
		.toEqual({ id: "t1", workSessionId: "wses_1" });
	expect(startChat.mock.lastCall?.[0]).toMatchObject({
		text: "Plan the offsite\n\nAsk Ada",
		workspaceId: null,
		files: [{ name: "menu.png" }, { name: "menu.png" }],
	});
});

it("shows started tasks and every other active session in progress, with their status", async () => {
	const { command, window } = await renderActivity(
		{ cards: [task("t1", "Plan the offsite", { workSessionId: "s1" })] },
		{
			workSessions: [
				workSession("s1", { title: "Session of the task", chatIds: ["c1"] }),
				workSession("s2", { title: "Fix login", chatIds: ["c2"] }),
				workSession("s3", { title: "Upgrade", chatIds: ["c3"] }),
				workSession("s4", { title: "Rename keys", archived: true }),
			],
			chats: [
				chat("c1", { status: "busy", workingSince: NOW }),
				chat("c2", { status: "idle", completedAt: NOW }),
				chat("c3", { status: "idle", pendingPermissionIds: ["p1"] }),
			],
			localStorage: {
				"kilo.workbench.last-visited:v1": JSON.stringify({
					sessions: { s2: NOW - 1000 },
					originChats: {},
				}),
			},
		},
	);
	await command("show");
	await openTab("In progress 3");
	await expect.element(row("Plan the offsite").getByText("Working")).toBeVisible();
	await expect.element(row("Fix login").getByText("Ready for review")).toBeVisible();
	await expect.element(row("Upgrade").getByText("Needs approval")).toBeVisible();
	await expect
		.element(page.getByRole("button", { name: "Session of the task", exact: true }))
		.not.toBeInTheDocument();
	await expect
		.element(page.getByRole("button", { name: "Fix login", exact: true }))
		.toHaveAccessibleDescription("No workspace Ready for review");
	const status = row("Fix login").getByText("Ready for review").element().parentElement!;
	const actions = page.getByTestId("activity-snooze-s2").element().parentElement!;
	const shown = () => [status, actions].map((element) => getComputedStyle(element).opacity);
	await expect.poll(shown).toEqual(["1", "0"]);
	await row("Fix login").hover();
	await expect.poll(shown).toEqual(["0", "1"]);
	await page.getByRole("button", { name: "Plan the offsite", exact: true }).click();
	await expect.poll(() => window().getState().activeWorkSessionId).toBe("s1");
});

it("snoozes for a set or custom time and brings items back", async () => {
	const { command, methods, update } = await renderActivity(
		{ cards: [task("t1", "Plan the offsite")] },
		{ workSessions: [workSession("s1", { title: "Fix login" })] },
	);
	methods.snooze.mockImplementation(({ id, until }) => update({ snoozed: { [id]: { until } } }));
	await command("show");
	await row("Plan the offsite").getByRole("button", { name: "Snooze" }).click();
	await page.getByRole("menuitem", { name: "Indefinitely" }).click();
	await expect.element(page.getByRole("tab", { name: "To-do", exact: true })).toBeVisible();
	await openTab("Snoozed 1");
	await expect.element(row("Plan the offsite").getByText("Until you bring it back")).toBeVisible();
	await row("Plan the offsite").getByRole("button", { name: "End snooze" }).click();
	await expect.poll(() => methods.unsnooze.mock.lastCall?.[0]).toEqual({ id: "t1" });

	await openTab("In progress 1");
	await row("Fix login").getByRole("button", { name: "Snooze" }).click();
	await page.getByRole("menuitem", { name: "Custom…" }).click();
	const when = page.getByLabelText("Date and time");
	await when.fill("2099-01-02T10:30");
	await page.getByRole("button", { name: "Snooze", exact: true }).last().click();
	await expect
		.poll(() => methods.snooze.mock.lastCall?.[0])
		.toEqual({ id: "s1", until: new Date(2099, 0, 2, 10, 30).getTime() });
});

it("checks items off in any tab, and reopens them from Done", async () => {
	const { command, methods } = await renderActivity(
		{
			cards: [
				task("t1", "Plan the offsite"),
				task("t2", "Book flights", { archivedAt: NOW }),
				task("t3", "Found by a check", { manual: false, archivedAt: NOW - 1 }),
			],
		},
		{ workSessions: [workSession("s1", { title: "Fix login", archived: true })] },
	);
	await command("show");
	await row("Plan the offsite").getByRole("checkbox", { name: "Done" }).click();
	await expect
		.poll(() => methods.setArchived.mock.lastCall?.[0])
		.toEqual({ id: "t1", archived: true });
	await openTab("Done");
	const finished = row("Fix login").getByRole("checkbox", { name: "Done" });
	await expect.element(finished).toBeChecked();
	await finished.click();
	await expect
		.poll(() => methods.setArchived.mock.lastCall?.[0])
		.toEqual({ id: "s1", archived: false });
});

it("lines titles up across tabs, and offers adding a task only in To-do", async () => {
	const evidence: Card["evidence"] = [
		{ source: "slack", url: "https://team.slack.com/archives/D12/p1234567890123456" },
		{ source: "github", url: "https://github.com/acme/app/pull/12" },
	];
	const { command } = await renderActivity(
		{ cards: [task("t1", "Review the export menu", { manual: false, evidence })] },
		{ workSessions: [workSession("s1", { title: "Fix login" })] },
	);
	await command("show");
	const titleLeft = async (id: string, title: string) => {
		const text = page.getByTestId(`activity-item-${id}`).getByText(title);
		await expect.element(text).toBeVisible();
		return text.element().getBoundingClientRect().left;
	};
	const inTodo = await titleLeft("t1", "Review the export menu");
	await openTab("In progress 1");
	expect(await titleLeft("s1", "Fix login")).toBe(inTodo);
	await expect.element(page.getByTestId("activity-add-task")).not.toBeInTheDocument();
});

it("keeps a checked item on screen until its row has closed, then goes on to the next", async () => {
	const cards = [
		task("t1", "Plan the offsite"),
		task("t2", "Book flights", { updatedAt: NOW - 1 }),
	];
	const { command, methods, update } = await renderActivity({ cards });
	methods.setArchived.mockImplementation(({ id }) =>
		update({ cards: cards.map((card) => (card.id === id ? { ...card, archivedAt: NOW } : card)) }),
	);
	await command("show");
	const first = page.getByTestId("activity-done-t1");
	await expect.element(first).toBeVisible();
	await userEvent.keyboard("{Tab}");
	first.element().focus();
	await userEvent.keyboard(" ");
	await expect.element(page.getByRole("tab", { name: "To-do 1" })).toBeVisible();
	await expect.element(first).toBeChecked();
	await expect.element(first).not.toBeInTheDocument();
	await expect.element(page.getByTestId("activity-done-t2")).toHaveFocus();
	expect(methods.setArchived).toHaveBeenCalledOnce();
});

it("brings a checked item back when it could not be marked done", async () => {
	const { command, methods } = await renderActivity({ cards: [task("t1", "Plan the offsite")] });
	methods.setArchived.mockRejectedValueOnce(new Error("disk full"));
	await command("show");
	const checkbox = page.getByTestId("activity-done-t1");
	await checkbox.click();
	await expect.element(page.getByText("Could not mark this done")).toBeInTheDocument();
	await expect.element(checkbox).not.toBeChecked();
	await expect.poll(() => checkbox.element().closest("li")!.offsetHeight).toBeGreaterThan(40);
});

it("deletes a task or session from any tab, once confirmed", async () => {
	const { command, methods } = await renderActivity(
		{ cards: [task("t1", "Plan the offsite"), task("t2", "Book flights", { archivedAt: NOW })] },
		{ workSessions: [workSession("s1", { title: "Fix login" })] },
	);
	await command("show");
	await row("Plan the offsite").getByRole("button", { name: "Delete task" }).click();
	const dialog = page.getByRole("alertdialog");
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	expect(methods.remove).not.toHaveBeenCalled();
	await openTab("In progress 1");
	await row("Fix login").getByRole("button", { name: "Delete session" }).click();
	await dialog.getByRole("button", { name: "Delete", exact: true }).click();
	await expect.poll(() => methods.remove.mock.lastCall?.[0]).toEqual({ id: "s1" });
	await expect.element(dialog).not.toBeInTheDocument();
	await openTab("Done");
	await row("Book flights").getByRole("button", { name: "Delete task" }).click();
	await dialog.getByRole("button", { name: "Delete", exact: true }).click();
	await expect.poll(() => methods.remove.mock.lastCall?.[0]).toEqual({ id: "t2" });
});

it("asks what to do with a worktree only this session uses, and says when it stays", async () => {
	const { command, methods } = await renderActivity(
		{ cards: [task("t1", "Plan the offsite", { workSessionId: "s1" })] },
		{
			workSessions: [workSession("s1", { branch: "kilo/offsite", directory: "/copies/offsite" })],
		},
	);
	methods.remove.mockResolvedValueOnce({ worktreeError: "It is locked." });
	await command("show");
	await openTab("In progress 1");
	await row("Plan the offsite").getByRole("button", { name: "Delete task" }).click();
	const dialog = page.getByRole("alertdialog");
	await dialog.getByRole("button", { name: "Delete with worktree" }).click();
	await expect
		.poll(() => methods.remove.mock.lastCall?.[0])
		.toEqual({ id: "t1", worktree: "delete" });
	await expect.element(page.getByText("It is locked.")).toBeInTheDocument();
	await row("Plan the offsite").getByRole("button", { name: "Delete task" }).click();
	await dialog.getByRole("button", { name: "Keep worktree" }).click();
	await expect
		.poll(() => methods.remove.mock.lastCall?.[0])
		.toEqual({ id: "t1", worktree: "keep" });
});
