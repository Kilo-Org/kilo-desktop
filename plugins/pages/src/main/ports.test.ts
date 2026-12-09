import { createServer, type AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

import { allocateLoopbackPort, choosePort, isLoopbackPortFree } from "./ports.js";

describe("loopback port probes", () => {
	it("allocates a free loopback port and reports when one is occupied", async () => {
		const free = await allocateLoopbackPort();
		expect(free).toBeGreaterThan(0);
		expect(await isLoopbackPortFree(free)).toBe(true);

		const server = createServer();
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const occupied = (server.address() as AddressInfo).port;
			expect(await isLoopbackPortFree(occupied)).toBe(false);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});

describe("choosePort", () => {
	it("keeps the saved port when it is free without reclaiming or allocating", async () => {
		const reclaim = vi.fn(async () => undefined);
		const allocate = vi.fn(async () => 40000);

		const port = await choosePort({
			saved: 31234,
			isFree: async () => true,
			allocate,
			reclaim,
		});

		expect(port).toBe(31234);
		expect(reclaim).not.toHaveBeenCalled();
		expect(allocate).not.toHaveBeenCalled();
	});

	it("reclaims a busy saved port and reuses it once freed", async () => {
		let freed = false;
		const reclaim = vi.fn(async () => {
			freed = true;
		});
		const allocate = vi.fn(async () => 40000);

		const port = await choosePort({
			saved: 31234,
			isFree: async () => freed,
			allocate,
			reclaim,
		});

		expect(port).toBe(31234);
		expect(reclaim).toHaveBeenCalledWith(31234);
		expect(allocate).not.toHaveBeenCalled();
	});

	it("allocates a fresh port when none was saved or the saved one stays busy", async () => {
		const reclaim = vi.fn(async () => undefined);
		const allocate = vi.fn(async () => 41111);

		await expect(
			choosePort({ saved: null, isFree: async () => false, allocate, reclaim }),
		).resolves.toBe(41111);
		expect(reclaim).not.toHaveBeenCalled();

		await expect(
			choosePort({ saved: 31234, isFree: async () => false, allocate, reclaim }),
		).resolves.toBe(41111);
		expect(reclaim).toHaveBeenCalledWith(31234);
	});
});
