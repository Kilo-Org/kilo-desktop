import { describe, expect, it, vi } from "vitest";

import { testPlugin } from "@kilo-desktop/kernel/testing";

import {
	AutoArchive,
	AutoArchiveRule,
	DEFAULT_INACTIVE_DAYS,
	INACTIVE_AUTO_ARCHIVE_RULE,
	type AutoArchiveRuleImplementation,
} from "../../contracts";
import {
	bootWorkSessions,
	chat,
	FakeCore,
	storageWithWorkspaces,
	type MemoryStorage,
} from "../test-boot";

const DAY = 24 * 60 * 60 * 1000;
const WAIT = { timeout: 5_000 };

/** A plugin contributing auto-archive rules, as kilo.git does. */
function rulesPlugin(
	entries: Record<string, unknown>[],
	implementations: Record<string, AutoArchiveRuleImplementation>,
) {
	return testPlugin("kilo.git", {
		manifest: { contributes: { extensions: { "kilo.work-sessions/auto-archive-rule": entries } } },
		entry: {
			activate: (sdk) => {
				for (const [id, implementation] of Object.entries(implementations)) {
					sdk.extensions.implement(AutoArchiveRule, id, implementation);
				}
			},
		},
	});
}

/**
 * Archives work sessions titled "marker": once one is archived, the check
 * that saw every earlier work session has run, so their state is final.
 */
const MARKER_RULE = { id: "marker", title: "Marker", configurable: false };
const markerRule: AutoArchiveRuleImplementation = {
	evaluate: ({ workSession }) =>
		workSession.title === "marker" ? { verdict: "archive", reason: "marker" } : null,
};

async function boot(
	options: {
		storage?: MemoryStorage;
		core?: FakeCore;
		plugins?: ReturnType<typeof rulesPlugin>[];
	} = {},
) {
	let clock = 1_000;
	let at = 1_000;
	const booted = await bootWorkSessions({
		...(options.storage ? { storage: options.storage } : {}),
		...(options.core ? { core: options.core } : {}),
		...(options.plugins ? { plugins: options.plugins } : {}),
		now: () => ++clock,
		options: { autoArchive: () => ({ now: () => at }) },
	});
	const autoArchive = booted.get.get(AutoArchive)!;
	return {
		...booted,
		autoArchive,
		/** Creates a marker and waits until a check archived it. */
		async checked() {
			const marker = await booted.workSessions.methods.create({
				workspaceId: "w1",
				title: "marker",
			});
			await vi.waitFor(() => expect(booted.byId(marker.id)?.archived).toBe(true), WAIT);
		},
		/** Moves automatic archiving's clock; work sessions keep their own. */
		advance(ms: number) {
			at += ms;
		},
		archived: () =>
			booted
				.list()
				.filter((workSession) => workSession.archived && workSession.title !== "marker")
				.map((workSession) => workSession.title),
	};
}

describe("automatic archiving", () => {
	it("archives work sessions inactive longer than the set days, 7 by default, unless pinned or busy", async () => {
		const core = new FakeCore();
		const host = await boot({
			core,
			plugins: [rulesPlugin([MARKER_RULE], { marker: markerRule })],
		});
		expect(host.autoArchive.getState().inactiveDays).toBe(DEFAULT_INACTIVE_DAYS);
		await host.workSessions.methods.create({ workspaceId: "w1", title: "idle" });
		const pinned = await host.workSessions.methods.create({ workspaceId: "w1", title: "pinned" });
		await host.workSessions.methods.setPinned({ id: pinned.id, pinned: true });
		const busy = await host.workSessions.methods.create({ workspaceId: "w1", title: "busy" });
		core.upsert(
			chat("ses_busy", {
				workSessionId: busy.id,
				activity: { status: "busy", pendingPermissionIds: [], pendingQuestionIds: [] },
			}),
		);
		await vi.waitFor(() => expect(host.byId(busy.id)?.chatIds).toEqual(["ses_busy"]), WAIT);
		host.advance((DEFAULT_INACTIVE_DAYS + 1) * DAY);

		await host.autoArchive.methods.update({ inactiveDays: DEFAULT_INACTIVE_DAYS + 2 });
		await host.checked();
		expect(host.archived()).toEqual([]);

		await host.autoArchive.methods.update({ inactiveDays: DEFAULT_INACTIVE_DAYS });

		await vi.waitFor(() => expect(host.archived()).toEqual(["idle"]), WAIT);
	});

	it("keeps a work session any applicable rule keeps, and applies a child rule only under its parent", async () => {
		const host = await boot({
			plugins: [
				rulesPlugin(
					[
						{
							id: "keep",
							title: "Keep",
							configurable: true,
							parent: INACTIVE_AUTO_ARCHIVE_RULE,
						},
						MARKER_RULE,
					],
					{
						keep: {
							evaluate: ({ workSession }) =>
								workSession.title === "idle" ? { verdict: "keep" } : null,
						},
						marker: markerRule,
					},
				),
			],
		});
		await host.workSessions.methods.create({ workspaceId: "w1", title: "idle" });
		host.advance(30 * DAY);

		await host.autoArchive.methods.update({ rules: { "kilo.git/keep": true } });
		await host.checked();
		expect(host.archived()).toEqual([]);

		await host.autoArchive.methods.update({ rules: { "kilo.git/keep": false } });
		await vi.waitFor(() => expect(host.archived()).toEqual(["idle"]), WAIT);
	});

	it("leaves a restored work session alone until its next turn starts", async () => {
		const core = new FakeCore();
		const listeners = new Set<() => void>();
		const host = await boot({
			core,
			plugins: [
				rulesPlugin([{ id: "closed", title: "Closed", configurable: false }, MARKER_RULE], {
					marker: markerRule,
					closed: {
						evaluate: ({ workSession }) =>
							workSession.title === "done" ? { verdict: "archive", reason: "closed" } : null,
						subscribe: (listener) => {
							listeners.add(listener);
							return () => listeners.delete(listener);
						},
					},
				}),
			],
		});
		const done = await host.workSessions.methods.create({ workspaceId: "w1", title: "done" });
		core.upsert(chat("ses_done", { workSessionId: done.id }));
		await vi.waitFor(() => expect(host.archived()).toEqual(["done"]), WAIT);

		await host.workSessions.methods.setArchived({ id: done.id, archived: false });
		for (const listener of listeners) listener();
		await host.checked();
		expect(host.archived()).toEqual([]);

		core.emit("turn-started", { chatId: "ses_done" });
		await vi.waitFor(() => expect(host.archived()).toEqual(["done"]), WAIT);
	});

	it("tells rules when the person last sent a message in the work session", async () => {
		const core = new FakeCore();
		const seen: number[] = [];
		const host = await boot({
			core,
			plugins: [
				rulesPlugin([{ id: "watch", title: "Watch", configurable: false }, MARKER_RULE], {
					marker: markerRule,
					watch: {
						evaluate: ({ workSession, userActivityAt }) => {
							if (workSession.title === "watched") seen.push(userActivityAt);
							return null;
						},
					},
				}),
			],
		});
		const watched = await host.workSessions.methods.create({ workspaceId: "w1", title: "watched" });
		core.upsert(chat("ses_root", { workSessionId: watched.id }));
		core.upsert(chat("ses_sub", { workSessionId: watched.id, parentId: "ses_root" }));
		await host.checked();
		expect(seen.at(-1)).toBe(watched.updatedAt);

		host.advance(DAY);
		core.emit("user-message", { chatId: "ses_sub", messageId: "m0", text: "agent" });
		await host.checked();
		expect(seen.at(-1)).toBe(watched.updatedAt);

		core.emit("user-message", { chatId: "ses_root", messageId: "m1", text: "hi" });
		await host.checked();
		expect(seen.at(-1)).toBe(1_000 + DAY);
	});

	it("keeps the person's settings across restarts", async () => {
		const storage = storageWithWorkspaces();
		const first = await boot({ storage });
		await first.autoArchive.methods.update({
			rules: { [INACTIVE_AUTO_ARCHIVE_RULE]: false },
			inactiveDays: 30,
		});

		const second = await boot({ storage });

		expect(second.autoArchive.getState()).toEqual({
			rules: { [INACTIVE_AUTO_ARCHIVE_RULE]: false },
			inactiveDays: 30,
		});
	});
});
