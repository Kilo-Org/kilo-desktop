import { afterEach, describe, expect, it, vi } from "vitest";

import { createEventBatcher, EVENT_BATCH_INTERVAL_MS } from "./event-batcher";
import type { KiloServerEvent } from "./events";

afterEach(() => {
	vi.useRealTimers();
});

const event = (type: string, data: Record<string, unknown> = {}): KiloServerEvent => ({
	type,
	data: { sessionID: "ses_1", ...data },
	sessionId: "ses_1",
});

const delta = (value: string, assistantMessageID = "msg_1") =>
	event("session.text.delta", { assistantMessageID, ordinal: 0, delta: value });

describe("createEventBatcher", () => {
	it("hands every event of an interval on as one batch", () => {
		vi.useFakeTimers();
		const deliver = vi.fn();
		const batcher = createEventBatcher(deliver);

		batcher.push(event("session.execution.started"));
		batcher.push(delta("Hel"));
		batcher.push(event("session.renamed", { title: "x" }));
		expect(deliver).not.toHaveBeenCalled();

		vi.advanceTimersByTime(EVENT_BATCH_INTERVAL_MS);
		expect(deliver).toHaveBeenCalledOnce();
		expect(deliver.mock.calls[0]![0].map((item: KiloServerEvent) => item.type)).toEqual([
			"session.execution.started",
			"session.text.delta",
			"session.renamed",
		]);
	});

	it("joins a run of deltas into the same part, keeping order", () => {
		vi.useFakeTimers();
		const deliver = vi.fn();
		const batcher = createEventBatcher(deliver);

		batcher.push(delta("Hel"));
		batcher.push(delta("lo"));
		batcher.push(delta("!", "msg_2"));
		batcher.push(event("session.renamed"));
		batcher.push(delta(" more"));
		batcher.flush();

		const [batch] = deliver.mock.calls[0]! as [KiloServerEvent[]];
		expect(batch.map((item) => [item.type, item.data.delta])).toEqual([
			["session.text.delta", "Hello"],
			["session.text.delta", "!"],
			["session.renamed", undefined],
			["session.text.delta", " more"],
		]);
	});

	it("delivers nothing for an empty interval, and drops what's queued when disposed", () => {
		vi.useFakeTimers();
		const deliver = vi.fn();
		const batcher = createEventBatcher(deliver);
		batcher.flush();
		batcher.push(delta("lost"));
		batcher.dispose();
		vi.advanceTimersByTime(EVENT_BATCH_INTERVAL_MS);

		expect(deliver).not.toHaveBeenCalled();
	});
});
