import { afterEach, expect, it, vi } from "vitest";

import type { ServerConnection } from "../../contracts";
import { createDiscoveryRunner } from "./runner";

afterEach(() => {
	vi.useRealTimers();
});

it("expires a stalled connection without starting any discovery calls", async () => {
	vi.useFakeTimers();
	const connect = vi.fn(() => new Promise<ServerConnection>(() => {}));
	const loadTools = vi.fn();
	const run = createDiscoveryRunner(connect);
	const result = run({
		system: "Discover work.",
		prompt: () => "Search.",
		schema: {},
		signal: new AbortController().signal,
		loadTools,
	});
	const rejected = expect(result).rejects.toMatchObject({ name: "TimeoutError" });
	await vi.advanceTimersByTimeAsync(300_000);
	await rejected;
	expect(loadTools).not.toHaveBeenCalled();
});
