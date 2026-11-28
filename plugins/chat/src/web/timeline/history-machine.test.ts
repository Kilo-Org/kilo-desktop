import { describe, expect, it } from "vitest";

import {
	canRequestFillProbe,
	canRequestScrollPage,
	createHistoryState,
	FILL_REQUESTED_EVENT,
	SCROLL_TOP_EVENT,
	SEEK_REQUESTED_EVENT,
	transitionHistory,
	type HistoryEvent,
	type HistoryState,
} from "./history-machine";

const sync = (patch: Partial<Extract<HistoryEvent, { type: "sync" }>> = {}): HistoryEvent => ({
	type: "sync",
	sessionId: "ses_1",
	ready: true,
	hidden: 0,
	more: true,
	following: false,
	oldest: "msg_50",
	...patch,
});

/** Runs events in order, returning the final state and every effect asked for. */
function run(events: readonly HistoryEvent[], state: HistoryState = createHistoryState()) {
	const effects: unknown[] = [];
	for (const event of events) {
		const next = transitionHistory(state, event);
		state = next.state;
		effects.push(...next.effects);
	}
	return { state, effects };
}

const detachedIdle = () => run([sync()]).state;

describe("history-machine", () => {
	it("stays inactive until the session's first page is loaded", () => {
		expect(run([sync({ ready: false })]).state).toEqual({ status: "inactive", attempt: 0 });
		expect(run([sync({ sessionId: undefined })]).state.status).toBe("inactive");
		expect(run([SCROLL_TOP_EVENT]).effects).toEqual([]);
	});

	it("is exhausted when nothing is hidden and the server holds no more", () => {
		expect(run([sync({ more: false })]).state.status).toBe("exhausted");
		expect(run([sync({ more: false }), SCROLL_TOP_EVENT]).effects).toEqual([]);
	});

	it("reveals hidden messages first, without loading, then checks the top again", () => {
		const { state, effects } = run([sync({ hidden: 120 }), SCROLL_TOP_EVENT]);
		expect(effects).toEqual([
			{ type: "reveal", sessionId: "ses_1" },
			{ type: "probe.schedule", probe: "top", attempt: 2 },
		]);
		expect(state).toMatchObject({ status: "idle", probe: "top" });
	});

	it("loads a server page only when nothing is hidden", () => {
		const { state, effects } = run([sync(), SCROLL_TOP_EVENT]);
		expect(effects).toEqual([{ type: "load.start", sessionId: "ses_1", attempt: 2 }]);
		expect(state.status).toBe("loading");
	});

	it("reveals when a probe near the top finds hidden messages, loads when none are", () => {
		const revealed = run([sync({ hidden: 40 }), SCROLL_TOP_EVENT]).state;
		const hiddenLeft = run(
			[sync({ hidden: 0 }), { type: "probe.settled", attempt: 2, load: true }],
			revealed,
		);
		expect(hiddenLeft.effects).toEqual([{ type: "load.start", sessionId: "ses_1", attempt: 3 }]);

		const moreHidden = run(
			[sync({ hidden: 10 }), { type: "probe.settled", attempt: 2, load: true }],
			revealed,
		);
		expect(moreHidden.effects).toEqual([
			{ type: "reveal", sessionId: "ses_1" },
			{ type: "probe.schedule", probe: "top", attempt: 3 },
		]);
	});

	it("checks a following view's fill on entry and after every page", () => {
		const entered = run([sync({ following: true })]);
		expect(entered.effects).toEqual([{ type: "probe.schedule", probe: "fill", attempt: 1 }]);
		const short = run([{ type: "probe.settled", attempt: 1, load: true }], entered.state);
		expect(short.effects).toEqual([{ type: "load.start", sessionId: "ses_1", attempt: 2 }]);
		const landed = run(
			[
				{
					type: "page.loaded",
					attempt: 2,
					previous: "msg_50",
					oldest: "msg_0",
					more: true,
					following: true,
				},
			],
			short.state,
		);
		expect(landed.effects).toEqual([{ type: "probe.schedule", probe: "fill", attempt: 3 }]);
		const filled = run([{ type: "probe.settled", attempt: 3, load: false }], landed.state);
		expect(filled.state).toEqual({
			status: "idle",
			target: { sessionId: "ses_1", hidden: 0 },
			attempt: 3,
		});
	});

	it("checks the top again after a page lands for a detached reader", () => {
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		expect(
			run(
				[
					{
						type: "page.loaded",
						attempt: 2,
						previous: "msg_50",
						oldest: "msg_0",
						more: true,
						following: false,
					},
				],
				loading,
			).effects,
		).toEqual([{ type: "probe.schedule", probe: "top", attempt: 3 }]);
	});

	it("runs out when the last page leaves nothing older", () => {
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		const done = run(
			[
				{
					type: "page.loaded",
					attempt: 2,
					previous: "msg_50",
					oldest: "msg_0",
					more: false,
					following: false,
				},
			],
			loading,
		);
		expect(done.state.status).toBe("exhausted");
	});

	it("stops paging when a page adds nothing, until the oldest message changes", () => {
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		const stalled = run(
			[
				{
					type: "page.loaded",
					attempt: 2,
					previous: "msg_50",
					oldest: "msg_50",
					more: true,
					following: false,
				},
			],
			loading,
		).state;
		expect(stalled).toMatchObject({ status: "exhausted", stalled: { oldest: "msg_50" } });
		expect(run([sync(), SCROLL_TOP_EVENT], stalled).effects).toEqual([]);
		expect(run([sync({ oldest: "msg_40" })], stalled).state.status).toBe("idle");
		expect(run([sync({ hidden: 30 })], stalled).state.status).toBe("idle");
	});

	it("ignores results from an earlier attempt", () => {
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		expect(transitionHistory(loading, { type: "page.failed", attempt: 1 }).state).toBe(loading);
		const idle = detachedIdle();
		expect(transitionHistory(idle, { type: "probe.settled", attempt: 0, load: true }).state).toBe(
			idle,
		);
	});

	it("cools down after a failure, aborting a page that timed out, then lets the reader retry", () => {
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		const timedOut = run([{ type: "page.timed-out", attempt: 2 }], loading);
		expect(timedOut.effects).toEqual([
			{ type: "load.abort" },
			{ type: "cooldown.start", attempt: 3 },
		]);
		expect(canRequestScrollPage(timedOut.state)).toBe(false);
		expect(run([SCROLL_TOP_EVENT], timedOut.state).effects).toEqual([]);

		const cooled = run(
			[{ type: "cooldown.settled", attempt: 3, following: false }],
			timedOut.state,
		).state;
		expect(canRequestScrollPage(cooled)).toBe(true);
		expect(run([SCROLL_TOP_EVENT], cooled).effects).toEqual([
			{ type: "load.start", sessionId: "ses_1", attempt: 4 },
		]);

		const failed = run([{ type: "page.failed", attempt: 2 }], loading);
		expect(failed.effects).toEqual([{ type: "cooldown.start", attempt: 3 }]);
		expect(
			run([{ type: "cooldown.settled", attempt: 3, following: true }], failed.state).effects,
		).toEqual([{ type: "probe.schedule", probe: "fill", attempt: 4 }]);
	});

	it("seeks a jump target only while idle", () => {
		expect(run([sync({ hidden: 5 }), SEEK_REQUESTED_EVENT]).effects).toContainEqual({
			type: "reveal",
			sessionId: "ses_1",
		});
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		expect(transitionHistory(loading, SEEK_REQUESTED_EVENT).state).toBe(loading);
	});

	it("queues one fill check at a time", () => {
		const idle = detachedIdle();
		expect(canRequestFillProbe(idle)).toBe(true);
		const probing = run([FILL_REQUESTED_EVENT], idle).state;
		expect(canRequestFillProbe(probing)).toBe(false);
		expect(transitionHistory(probing, FILL_REQUESTED_EVENT).state).toBe(probing);
	});

	it("starts over for another session, releasing the work it owned", () => {
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		const switched = run([sync({ sessionId: "ses_2", following: true })], loading);
		expect(switched.effects).toEqual([
			{ type: "load.abort" },
			{ type: "probe.schedule", probe: "fill", attempt: 3 },
		]);
		expect(run([{ type: "disposed" }], switched.state)).toEqual({
			state: { status: "inactive", attempt: 4 },
			effects: [{ type: "probe.cancel" }],
		});
	});

	it("tracks how many messages are hidden while loading, and hands back the same state on an unchanged sync", () => {
		const loading = run([sync(), SCROLL_TOP_EVENT]).state;
		expect(run([sync({ hidden: 7 })], loading).state).toMatchObject({
			status: "loading",
			target: { hidden: 7 },
		});
		const idle = detachedIdle();
		expect(transitionHistory(idle, sync()).state).toBe(idle);
	});
});
