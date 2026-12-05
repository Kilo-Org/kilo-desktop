import { describe, expect, it } from "vitest";

import {
	AUTO_COLLAPSE_DELAY_MS,
	createDisclosureMemory,
	createDisclosureState,
	INITIAL_DISCLOSURE,
	transitionDisclosure,
	viewDisclosure,
	type DisclosureCandidate,
	type DisclosureEvent,
	type DisclosureState,
} from "./disclosure-machine";

const running = (start: number, end = start, expands = true): DisclosureCandidate => ({
	start,
	end,
	expands,
});

const observe = (state: DisclosureState, now: number, candidate: DisclosureCandidate | null) =>
	transitionDisclosure(state, { type: "observed", now, candidate });

/** Runs events in order, returning the final state and every effect asked for. */
function run(events: readonly DisclosureEvent[], state: DisclosureState = INITIAL_DISCLOSURE) {
	const effects: unknown[] = [];
	for (const event of events) {
		const next = transitionDisclosure(state, event);
		state = next.state;
		effects.push(...next.effects);
	}
	return { state, effects, view: viewDisclosure(state) };
}

describe("disclosure-machine", () => {
	it("starts closed with nothing live", () => {
		expect(viewDisclosure(INITIAL_DISCLOSURE)).toEqual({
			open: false,
			live: false,
			settlingStart: null,
			progress: -1,
		});
		expect(createDisclosureState()).toEqual(INITIAL_DISCLOSURE);
	});

	it("opens on its own while a part worth showing runs", () => {
		const { view, effects } = run([{ type: "observed", now: 0, candidate: running(0, 1) }]);
		expect(view).toMatchObject({ open: true, live: true, progress: 1 });
		expect(effects).toEqual([]);
	});

	it("stays closed while a lone call runs, but holds its label once it settles", () => {
		const { view, state } = run([
			{ type: "observed", now: 0, candidate: running(0, 0, false) },
			{ type: "observed", now: 10, candidate: null },
		]);
		expect(view).toEqual({ open: false, live: false, settlingStart: 0, progress: 0 });
		expect(state.collapseAt).toBe(10 + AUTO_COLLAPSE_DELAY_MS);
	});

	it("holds open for the collapse delay after the live part settles, then collapses", () => {
		const opened = createDisclosureState(running(0, 1));
		const settled = observe(opened, 100, null);
		expect(settled.effects).toEqual([{ type: "collapse.schedule", delay: AUTO_COLLAPSE_DELAY_MS }]);
		expect(viewDisclosure(settled.state)).toMatchObject({
			open: true,
			live: false,
			settlingStart: 0,
		});

		const collapsed = transitionDisclosure(settled.state, {
			type: "collapse.due",
			now: 100 + AUTO_COLLAPSE_DELAY_MS,
		});
		expect(viewDisclosure(collapsed.state)).toEqual({
			open: false,
			live: false,
			settlingStart: null,
			progress: 1,
		});
	});

	it("schedules the collapse once, however often it is observed meanwhile", () => {
		const settled = observe(createDisclosureState(running(0)), 100, null).state;
		const again = observe(settled, 500, null);
		expect(again.state).toBe(settled);
		expect(again.effects).toEqual([]);
	});

	it("cancels the collapse when work resumes", () => {
		const settled = observe(createDisclosureState(running(0)), 100, null).state;
		const resumed = observe(settled, 200, running(1));
		expect(resumed.effects).toEqual([{ type: "collapse.cancel" }]);
		expect(viewDisclosure(resumed.state)).toMatchObject({ open: true, live: true, progress: 1 });
		expect(resumed.state.collapseAt).toBeNull();
	});

	it("waits out a timer that fires early", () => {
		const settled = observe(createDisclosureState(running(0)), 100, null).state;
		const early = transitionDisclosure(settled, { type: "collapse.due", now: 600 });
		expect(early.state).toBe(settled);
		expect(early.effects).toEqual([
			{ type: "collapse.schedule", delay: 100 + AUTO_COLLAPSE_DELAY_MS - 600 },
		]);
	});

	it("ignores a collapse that is not due or while live", () => {
		const live = createDisclosureState(running(0));
		expect(transitionDisclosure(live, { type: "collapse.due", now: 99_999 }).state).toBe(live);
		expect(transitionDisclosure(INITIAL_DISCLOSURE, { type: "collapse.due", now: 1 }).state).toBe(
			INITIAL_DISCLOSURE,
		);
	});

	it("only moves forward: an earlier part never becomes the live one again", () => {
		const later = observe(createDisclosureState(running(0)), 0, running(3)).state;
		const earlier = observe(later, 10, running(1));
		expect(viewDisclosure(earlier.state)).toMatchObject({
			live: false,
			progress: 3,
			settlingStart: 3,
		});
	});

	it("follows the live run as it grows from the same start", () => {
		const first = createDisclosureState(running(2, 2, false));
		const grown = observe(first, 10, running(2, 4, true)).state;
		expect(grown.lastActive).toEqual({ furthest: 4, start: 2, expands: true });
		expect(viewDisclosure(grown).open).toBe(true);
	});

	it("hands back the same state while nothing changes", () => {
		const live = createDisclosureState(running(0, 1));
		const again = observe(live, 5, running(0, 1));
		expect(again.state).toBe(live);
		expect(observe(INITIAL_DISCLOSURE, 5, null).state).toBe(INITIAL_DISCLOSURE);
	});

	it("lets the reader override it for good", () => {
		const settling = observe(createDisclosureState(running(0)), 100, null).state;
		const closed = transitionDisclosure(settling, { type: "toggled", open: false });
		expect(closed.effects).toEqual([{ type: "collapse.cancel" }]);
		expect(viewDisclosure(closed.state)).toMatchObject({ open: false, settlingStart: null });

		const resumed = observe(closed.state, 200, running(1));
		expect(viewDisclosure(resumed.state)).toMatchObject({ open: false, live: true });

		const opened = transitionDisclosure(resumed.state, { type: "toggled", open: true });
		const settledAgain = observe(opened.state, 300, null);
		expect(settledAgain.effects).toEqual([]);
		expect(viewDisclosure(settledAgain.state)).toMatchObject({ open: true, settlingStart: null });
	});

	it("keeps its state across an unmount, and collapses on remount when the collapse fell due meanwhile", () => {
		const memory = createDisclosureMemory();
		memory.set(
			"activity:msg_a:read-1",
			observe(createDisclosureState(running(0)), 100, null).state,
		);

		const restored = memory.get("activity:msg_a:read-1")!;
		const soon = transitionDisclosure(restored, { type: "mounted", now: 1000 });
		expect(soon.effects).toEqual([
			{ type: "collapse.schedule", delay: 100 + AUTO_COLLAPSE_DELAY_MS - 1000 },
		]);
		expect(viewDisclosure(soon.state).open).toBe(true);

		const late = transitionDisclosure(restored, { type: "mounted", now: 10_000 });
		expect(late.effects).toEqual([]);
		expect(viewDisclosure(late.state).open).toBe(false);

		const toggled = transitionDisclosure(INITIAL_DISCLOSURE, { type: "toggled", open: true }).state;
		memory.set("subgroup:reading:0", toggled);
		expect(
			transitionDisclosure(memory.get("subgroup:reading:0")!, { type: "mounted", now: 1 }).state,
		).toBe(toggled);
	});
});
