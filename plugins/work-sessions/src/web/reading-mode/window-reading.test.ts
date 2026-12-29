import { describe, expect, it } from "vitest";

import type { PluginSdk } from "@kilo-desktop/kernel";

import type { ReadablePane } from "../../contracts";
import { WindowReading } from "./window-reading";

/** A window with no shell or telemetry: nothing to call, so every lookup is null. */
const window = () =>
	new WindowReading({ domainObjects: { get: () => null } } as unknown as PluginSdk);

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

	it("doesn't start on a pane that went away while it was starting", async () => {
		const reading = window();
		const pane = reading.paneReading("a", "pane_1");
		const stop = pane.offer(doc);

		const entering = pane.enter({ kind: "doc", block: 0 }, "rail");
		stop();
		await entering;

		expect(reading.controller.session()).toBeNull();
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
