import { describe, expect, it, vi } from "vitest";

import { detectContextWindows } from "./detect-context-windows";

const connection = { baseUrl: "http://host/v1" };
const ids = (count: number) => Array.from({ length: count }, (_, index) => `m${String(index)}`);

describe("detectContextWindows", () => {
	it("asks in one request for up to 1,000 models", async () => {
		const detect = vi.fn(async ({ modelIds }: { modelIds: string[] }) => ({
			contextWindows: Object.fromEntries(modelIds.map((id) => [id, 8_192])),
		}));

		const found = await detectContextWindows(detect, connection, ids(1_000));

		expect(detect).toHaveBeenCalledOnce();
		expect(detect.mock.calls[0]?.[0].modelIds).toHaveLength(1_000);
		expect(found.size).toBe(1_000);
	});

	it("splits 1,001 models into two requests and merges their answers", async () => {
		const detect = vi.fn(async ({ modelIds }: { modelIds: string[] }) => ({
			contextWindows: Object.fromEntries(modelIds.map((id) => [id, 16_384])),
		}));

		const found = await detectContextWindows(detect, connection, ids(1_001));

		expect(detect).toHaveBeenCalledTimes(2);
		expect(detect.mock.calls.map(([input]) => input.modelIds.length)).toEqual([1_000, 1]);
		expect(found.get("m0")).toBe(16_384);
		expect(found.get("m1000")).toBe(16_384);
	});

	it("keeps the other batches when one fails", async () => {
		const detect = vi
			.fn()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce({ contextWindows: { m1000: 4_096 } });

		const found = await detectContextWindows(detect, connection, ids(1_001));

		expect(found.size).toBe(1);
		expect(found.get("m1000")).toBe(4_096);
	});
});
