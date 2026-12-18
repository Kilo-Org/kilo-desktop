import { describe, expect, it, vi } from "vitest";

import { USER_PLUGINS_CHANNEL } from "@kilo-desktop/kernel";

import { userPluginRegistrations } from "./user-plugins";

const entry = { register: () => {} };
const definitions = { domainObjects: [] };

function modules(table: Record<string, unknown>) {
	return vi.fn(async (url: string) => {
		if (!(url in table)) throw new Error(`Failed to fetch ${url}`);
		return table[url];
	});
}

describe("userPluginRegistrations", () => {
	it("imports each user plugin's contracts and window entry from main's list", async () => {
		const request = vi.fn(async () => [
			{ manifest: { id: "acme.both" }, contracts: "/c.js", web: "/w.js" },
			{ manifest: { id: "acme.main-only" } },
		]);

		const registrations = await userPluginRegistrations({
			request,
			logger: { error: vi.fn() },
			importModule: modules({ "/c.js": { definitions }, "/w.js": { default: entry } }),
		});

		expect(request).toHaveBeenCalledWith(USER_PLUGINS_CHANNEL, null);
		expect(registrations).toEqual([
			{ manifest: { id: "acme.both" }, source: "user", definitions, entry },
			{ manifest: { id: "acme.main-only" }, source: "user" },
		]);
	});

	it("registers a plugin whose modules fail to load with an entry that fails, so the kernel reports it", async () => {
		const registrations = await userPluginRegistrations({
			request: async () => [
				{ manifest: { id: "acme.missing" }, web: "/gone.js" },
				{ manifest: { id: "acme.odd" }, web: "/odd.js" },
				{ manifest: { id: "acme.bad-contracts" }, contracts: "/null.js", web: "/ok.js" },
				{ manifest: { id: "acme.ok" }, web: "/ok.js" },
			],
			logger: { error: vi.fn() },
			importModule: modules({
				"/odd.js": { default: 42 },
				"/null.js": { default: null },
				"/ok.js": { default: entry },
			}),
		});

		expect(registrations.map((registration) => registration.manifest)).toEqual([
			{ id: "acme.missing" },
			{ id: "acme.odd" },
			{ id: "acme.bad-contracts" },
			{ id: "acme.ok" },
		]);
		const [missing, odd, badContracts, ok] = registrations;
		expect(ok!.entry).toBe(entry);
		for (const failed of [missing!, odd!, badContracts!]) {
			expect(failed.definitions).toBeUndefined();
			expect(() => failed.entry!.register({} as never)).toThrow();
		}
		expect(() => missing!.entry!.register({} as never)).toThrow("Failed to fetch /gone.js");
		expect(() => badContracts!.entry!.register({} as never)).toThrow(
			"Its contracts module must export `definitions`.",
		);
	});

	it("registers a plugin whose contracts export malformed definitions as failing", async () => {
		const registrations = await userPluginRegistrations({
			request: async () => [
				{ manifest: { id: "acme.object" }, contracts: "/object.js" },
				{ manifest: { id: "acme.null" }, contracts: "/null-item.js" },
			],
			logger: { error: vi.fn() },
			importModule: modules({
				"/object.js": { definitions: { domainObjects: {} } },
				"/null-item.js": { definitions: { entities: [null] } },
			}),
		});

		for (const registration of registrations) {
			expect(registration.definitions).toBeUndefined();
			expect(() => registration.entry!.register({} as never)).toThrow(/definitions/);
		}
	});

	it("keeps a plugin's contracts when only its window entry fails, so its declarations stay known", async () => {
		const [registration] = await userPluginRegistrations({
			request: async () => [{ manifest: { id: "acme.half" }, contracts: "/c.js", web: "/gone.js" }],
			logger: { error: vi.fn() },
			importModule: modules({ "/c.js": { definitions } }),
		});

		expect(registration!.definitions).toEqual(definitions);
		expect(() => registration!.entry!.register({} as never)).toThrow("Failed to fetch /gone.js");
	});

	it("gives a plugin whose contracts export nothing empty definitions", async () => {
		const [registration] = await userPluginRegistrations({
			request: async () => [{ manifest: { id: "acme.empty" }, contracts: "/empty.js" }],
			logger: { error: vi.fn() },
			importModule: modules({ "/empty.js": {} }),
		});

		expect(registration).toEqual({
			manifest: { id: "acme.empty" },
			source: "user",
			definitions: {},
		});
	});

	it("gives up on a plugin whose modules never finish loading, so the window still boots", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			let startStuck!: () => void;
			const stuckStarted = new Promise<void>((resolve) => {
				startStuck = resolve;
			});
			const loading = userPluginRegistrations({
				request: async () => [
					{ manifest: { id: "acme.stuck" }, web: "/stuck.js" },
					{ manifest: { id: "acme.ok" }, web: "/ok.js" },
				],
				logger: { error: vi.fn() },
				importTimeoutMs: 5_000,
				importModule: async (url) => {
					if (url === "/ok.js") return { default: entry };
					startStuck();
					// A top-level await that never settles.
					return new Promise(() => {});
				},
			});
			await stuckStarted;
			await vi.advanceTimersByTimeAsync(5_000);

			const [stuck, ok] = await loading;

			expect(ok!.entry).toBe(entry);
			expect(() => stuck!.entry!.register({} as never)).toThrow(
				/didn't finish loading within 5 seconds/,
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("loads none when main can't list them", async () => {
		const registrations = await userPluginRegistrations({
			request: async () => {
				throw new Error("no handler");
			},
			logger: { error: vi.fn() },
		});

		expect(registrations).toEqual([]);
	});
});
