import { describe, expect, it, vi } from "vitest";

import type { PluginSdk } from "@kilo-desktop/kernel";

import type { ReadablePane } from "../../contracts";
import { WindowReading } from "./window-reading";

/** A window with only these domain objects, by id; every other lookup is null. */
const window = (domainObjects: Record<string, unknown> = {}) =>
	new WindowReading({
		domainObjects: { get: ({ id }: { id: string }) => domainObjects[id] ?? null },
	} as unknown as PluginSdk);

const doc: ReadablePane = {
	available: () => true,
	targetNearMiddle: () => ({ kind: "doc", block: 0 }),
	reveal: () => {},
	entryContext: () => ({ blockCount: 1, streaming: false }),
};

describe("WindowReading", () => {
	it("tells apart panes of two work sessions that share an id", async () => {
		const reading = window();
		const first = reading.paneReading("a", "pane_1");
		const second = reading.paneReading("b", "pane_1");
		first.offer(doc);
		const stopSecond = second.offer(doc);

		await first.enter({ kind: "doc", block: 0 }, "rail");
		stopSecond();

		expect(first.view()).toMatchObject({ target: { kind: "doc" } });
		expect(second.view()).toBeNull();
		expect(reading.controller.session()).toMatchObject({ workSessionId: "a" });
	});

	it("records a visit only when one starts, and one however often it is asked for", async () => {
		const recordFocusEntered = vi.fn(async () => null);
		const reading = window({
			"kilo.shell/reading-usage": {
				getState: () => ({ focusVisits: 0, lastFocusEnteredAt: null, lastFocusExit: null }),
				methods: { recordFocusEntered },
			},
		});
		const pane = { workSessionId: "a", paneId: "pane_1" };
		const enter = () => reading.enter(pane, { kind: "doc", block: 0 }, "rail");
		const stop = reading.paneReading("a", "pane_1").offer(doc);
		stop();

		await expect(enter()).resolves.toBe(false);
		expect(recordFocusEntered).not.toHaveBeenCalled();

		reading.paneReading("a", "pane_1").offer(doc);
		await expect(Promise.all([enter(), enter()])).resolves.toEqual([true, true]);
		expect(recordFocusEntered).toHaveBeenCalledOnce();
	});

	it("keeps a pane's handle while the pane exists, and forgets it after", () => {
		const reading = window();
		const kept = reading.paneReading("a", "pane_1");
		const closed = reading.paneReading("a", "pane_2");

		reading.forgetPanesExcept((workSessionId, paneId) => paneId === "pane_1");

		expect(reading.paneReading("a", "pane_1")).toBe(kept);
		expect(reading.paneReading("a", "pane_2")).not.toBe(closed);
	});
});
