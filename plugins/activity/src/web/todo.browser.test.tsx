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
const inSection = (name: string, title: string) =>
	page.getByRole("list", { name }).getByRole("button", { name: title, exact: true });
const file = (name: string, type: string, size = 4) =>
	new File([new Uint8Array(size)], name, { type });

it("adds tasks one after another, with notes, files and a workspace", async () => {
	const { command, methods, startChat, update } = await renderActivity();
	methods.addTask.mockImplementation(({ title }) => {
		update({ cards: [task("new", title)] });
		return { id: "new" };
	});
	await command("show");
	const composer = page.getByRole("form", { name: "New task" });
	const input = composer.getByLabelText("Task", { exact: true });
	await expect.element(composer.getByRole("button", { name: "Add task" })).toBeDisabled();
	await expect.element(composer.getByRole("button", { name: "Start task" })).toBeDisabled();
	await input.fill("Plan the offsite");
	await userEvent.keyboard("{Shift>}{Enter}{/Shift}Ask Ada");
	await composer
		.getByTestId("activity-task-files")
		.upload([file("menu.png", "image/png"), file("draft.txt", "text/plain")]);
	await composer.getByRole("button", { name: "Remove draft.txt" }).click();
	await composer.getByRole("button", { name: "Workspace: Website" }).click();
	await page.getByRole("menuitemradio", { name: "Example App" }).click();
	await openTab("Done");
	await openTab("Active");
	await expect.element(input).toHaveValue("Plan the offsite\nAsk Ada");
	await composer.getByRole("button", { name: "Add task" }).click();
	await expect
		.poll(() => methods.addTask.mock.lastCall?.[0])
		.toEqual({
			title: "Plan the offsite",
			note: "Ask Ada",
			workspaceId: "Example App",
			attachments: [{ name: "menu.png", mime: "image/png", data: "AAAAAA==" }],
		});
	await expect.element(inSection("To-do", "Plan the offsite")).toBeVisible();
	await expect.element(input).toHaveValue("");
	await expect.element(input).toHaveFocus();
	await userEvent.keyboard("Book flights{Enter}");
	await expect.poll(() => methods.addTask.mock.lastCall?.[0].title).toBe("Book flights");
	expect(startChat).not.toHaveBeenCalled();
});

it("adds and starts a task at once, and keeps it in To-do when it can't start", async () => {
	const { command, methods, startChat, update } = await renderActivity(
		{},
		{ workSessions: [workSession("s1", { title: "Session of the task" })] },
	);
	const added = (title: string, patch: Partial<Card> = {}) =>
		update({ cards: [task("new", title, patch)] });
	methods.addTask.mockImplementation(({ title }) => {
		added(title);
		return { id: "new" };
	});
	methods.startTask.mockImplementation(({ workSessionId }) =>
		added("Plan the offsite", { workSessionId }),
	);
	let settle!: { resolve: (started: { workSessionId: string }) => void; reject: () => void };
	startChat.mockImplementation(
		() =>
			new Promise((resolve, reject) => {
				settle = { resolve, reject: () => reject(new Error("offline")) };
			}),
	);
	await command("show");
	await page.getByTestId("activity-task-input").fill("Plan the offsite\nAsk Ada");
	await page.getByTestId("activity-task-files").upload(file("menu.png", "image/png"));
	await page.getByTestId("activity-task-start").click();
	const starting = row("Plan the offsite").getByRole("button", { name: "Starting..." });
	await expect.element(starting).toBeDisabled();
	expect(startChat.mock.lastCall?.[0]).toMatchObject({
		cards: [{ text: "Help me with this task: Plan the offsite\n\nAsk Ada" }],
		workspaceId: "Website",
		files: [{ name: "menu.png" }],
		send: true,
	});
	settle.reject();
	await expect.element(page.getByText("Could not start the task")).toBeInTheDocument();
	await expect.element(starting).not.toBeInTheDocument();
	await expect.element(inSection("To-do", "Plan the offsite")).toBeVisible();

	await page.getByTestId("activity-task-input").fill("Plan the offsite");
	await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
	await expect.element(starting).toBeDisabled();
	settle.resolve({ workSessionId: "s1" });
	await expect.element(inSection("In progress", "Plan the offsite")).toBeVisible();
});

it("marks a task Kilo found as new until its details are opened", async () => {
	const cards = [
		task("mine", "Plan the offsite"),
		task("found", "Review the migration", { manual: undefined, unread: true }),
	];
	const { command, methods, update } = await renderActivity({ cards });
	methods.markRead.mockImplementation(({ id }) =>
		update({
			cards: cards.map((card) => (card.id === id ? { ...card, unread: undefined } : card)),
		}),
	);
	await command("show");
	const found = page.getByTestId("activity-item-found");
	await expect.element(page.getByTestId("activity-new")).toBeVisible();
	await expect.element(found).toHaveAccessibleDescription(/New$/);
	await row("Plan the offsite").getByRole("button", { name: "Details" }).click();
	expect(methods.markRead).not.toHaveBeenCalled();
	await found.click();
	await expect.element(page.getByTestId("activity-new")).not.toBeInTheDocument();
	expect(methods.markRead).toHaveBeenCalledExactlyOnceWith({ id: "found" }, expect.anything());
	await found.click();
	await expect.element(found).toHaveAttribute("aria-expanded", "false");
	await expect.element(page.getByTestId("activity-new")).not.toBeInTheDocument();
});

it("collapses a section, keeping what was typed in it, and remembers that", async () => {
	const { command, window } = await renderActivity(
		{ cards: [task("t1", "Plan the offsite")] },
		{ workSessions: [workSession("s1", { title: "Fix login" })] },
	);
	await command("show");
	await row("Plan the offsite").getByRole("button", { name: "Plan the offsite" }).click();
	const context = page.getByRole("textbox", { name: "Context for Kilo" });
	await context.fill("Lisbon, in May");
	const toggle = page.getByRole("button", { name: "To-do 1" });
	await toggle.click();
	await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
	await expect.element(page.getByRole("list", { name: "To-do" })).not.toBeInTheDocument();
	await expect.element(inSection("In progress", "Fix login")).toBeVisible();
	await toggle.click();
	await expect.element(context).toHaveValue("Lisbon, in May");

	await toggle.click();
	await window().methods.showView({ view: null });
	await expect.element(page.getByTestId("activity-view")).not.toBeInTheDocument();
	await command("show");
	await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
});

it("keeps what was typed when a file is too large or saving fails", async () => {
	const { command, methods } = await renderActivity();
	methods.addTask.mockRejectedValueOnce(new Error("disk full"));
	await command("show");
	const composer = page.getByRole("form", { name: "New task" });
	const input = composer.getByLabelText("Task", { exact: true });
	await input.fill("Plan the offsite");
	await composer
		.getByTestId("activity-task-files")
		.upload(file("video.mov", "video/quicktime", 20 * 1024 * 1024 + 1));
	await expect
		.element(composer.getByRole("alert").getByText("video.mov is larger than 20 MB."))
		.toBeVisible();
	await input.click();
	await userEvent.keyboard("{Enter}");
	await expect
		.element(composer.getByRole("alert").getByText("Could not add the task. Try again."))
		.toBeVisible();
	await expect.element(input).toHaveValue("Plan the offsite");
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
		text: "",
		cards: [
			{
				title: "Plan the offsite",
				text: "Help me with this task: Plan the offsite\n\nAsk Ada",
				data: { summary: "Ask Ada", sources: [], more: 0 },
			},
		],
		workspaceId: null,
		files: [{ name: "menu.png" }, { name: "menu.png" }],
	});
});

it("sends what the person adds with the task, and stays in the list", async () => {
	const cards = [
		task("t1", "Plan the offsite"),
		task("t2", "Book flights", { updatedAt: NOW - 1 }),
	];
	const { command, methods, startChat, update, window } = await renderActivity(
		{ cards },
		{ workSessions: [workSession("s1", { title: "Session of the task" })] },
	);
	let kiloHasIt!: (started: { workSessionId: string }) => void;
	startChat.mockReturnValueOnce(new Promise((resolve) => (kiloHasIt = resolve)));
	methods.startTask.mockImplementation(({ id, workSessionId }) =>
		update({ cards: cards.map((card) => (card.id === id ? { ...card, workSessionId } : card)) }),
	);
	await command("show");
	await page.getByRole("button", { name: "Plan the offsite" }).click();
	await page.getByRole("textbox", { name: "Context for Kilo" }).fill("  Lisbon, in May ");
	await userEvent.keyboard("{ControlOrMeta>}{Enter}{Enter}{/ControlOrMeta}");
	await expect.element(page.getByRole("button", { name: "Starting..." })).toBeDisabled();
	expect(methods.startTask).not.toHaveBeenCalled();

	kiloHasIt({ workSessionId: "s1" });
	await expect.element(inSection("In progress", "Plan the offsite")).toBeVisible();
	await expect.element(inSection("To-do", "Plan the offsite")).not.toBeInTheDocument();
	expect(startChat).toHaveBeenCalledOnce();
	expect(startChat.mock.lastCall![0]).toMatchObject({ text: "Lisbon, in May", send: true });
	await expect.element(page.getByRole("tab", { name: "Active 2" })).toBeVisible();
	await expect.element(page.getByTestId("activity-done-t2")).toHaveFocus();
	expect(window().getState().activeWorkSessionId).toBeNull();

	await page.getByRole("button", { name: "Open", exact: true }).click();
	await expect.poll(() => window().getState().activeWorkSessionId).toBe("s1");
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
				workSession("s5", { title: "Bump Electron", chatIds: ["c5"] }),
			],
			chats: [
				chat("c1", { status: "busy", workingSince: NOW }),
				chat("c2", { status: "idle", completedAt: NOW }),
				chat("c3", { status: "idle", pendingPermissionIds: ["p1"] }),
				chat("c5", { completedAt: NOW, lastError: { name: "ApiError", message: "Offline" } }),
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
	await expect.element(page.getByRole("tab", { name: "Active 4" })).toBeVisible();
	await expect.element(inSection("In progress", "Plan the offsite")).toBeVisible();
	await expect.element(row("Plan the offsite").getByText("Working")).toBeVisible();
	await expect.element(row("Fix login").getByText("Ready for review")).toBeVisible();
	await expect.element(row("Upgrade").getByText("Needs attention")).toBeVisible();
	await expect.element(row("Bump Electron").getByText("Stopped with an error")).toBeVisible();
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
	await expect.element(page.getByRole("tab", { name: "Active 1", exact: true })).toBeVisible();
	await openTab("Snoozed 1");
	await expect.element(row("Plan the offsite").getByText("Until you bring it back")).toBeVisible();
	await row("Plan the offsite").getByRole("button", { name: "End snooze" }).click();
	await expect.poll(() => methods.unsnooze.mock.lastCall?.[0]).toEqual({ id: "t1" });

	await openTab("Active 1");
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
				task("t3", "Found by a check", {
					manual: false,
					archivedAt: NOW - 1,
					finished: "Fixed by pull request #12",
				}),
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
	await expect
		.element(row("Found by a check").getByText("Checked off by Kilo: Fixed by pull request #12"))
		.toBeVisible();
	await expect.element(row("Book flights").getByText("Checked off")).not.toBeInTheDocument();
	const finished = row("Fix login").getByRole("checkbox", { name: "Done" });
	await expect.element(finished).toBeChecked();
	await finished.click();
	await expect
		.poll(() => methods.setArchived.mock.lastCall?.[0])
		.toEqual({ id: "s1", archived: false });
});

it("lines titles up across sections, and offers adding a task only in Active", async () => {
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
	expect(await titleLeft("s1", "Fix login")).toBe(inTodo);
	await openTab("Snoozed");
	await expect.element(page.getByTestId("activity-task-editor")).not.toBeInTheDocument();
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
	await expect.element(page.getByRole("tab", { name: "Active 1" })).toBeVisible();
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
