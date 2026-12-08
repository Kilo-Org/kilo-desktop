import { describe, expect, it, vi } from "vitest";

import { EXTERNAL_PLUGINS_CHANNEL } from "@kilo-desktop/kernel";

import { externalPluginRegistrations } from "./external-plugins";

const entry = { register: () => {} };
const definitions = { domainObjects: [] };

function modules(table: Record<string, unknown>) {
	return vi.fn(async (url: string) => {
		if (!(url in table)) throw new Error(`Failed to fetch ${url}`);
		return table[url];
	});
}

describe("externalPluginRegistrations", () => {
	it("imports each local plugin's contracts and window entry from main's list", async () => {
		const request = vi.fn(async () => [
			{ manifest: { id: "acme.both" }, contracts: "/c.js", web: "/w.js" },
			{ manifest: { id: "acme.main-only" } },
		]);

		const registrations = await externalPluginRegistrations({
			request,
			logger: { error: vi.fn() },
			importModule: modules({ "/c.js": { definitions }, "/w.js": { default: entry } }),
		});

		expect(request).toHaveBeenCalledWith(EXTERNAL_PLUGINS_CHANNEL, null);
		expect(registrations).toEqual([
			{ manifest: { id: "acme.both" }, source: "external", definitions, entry },
			{ manifest: { id: "acme.main-only" }, source: "external" },
		]);
	});

	it("registers a plugin whose modules fail to load with an entry that fails, so the kernel reports it", async () => {
		const registrations = await externalPluginRegistrations({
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

	it("gives a plugin whose contracts export nothing empty definitions", async () => {
		const [registration] = await externalPluginRegistrations({
			request: async () => [{ manifest: { id: "acme.empty" }, contracts: "/empty.js" }],
			logger: { error: vi.fn() },
			importModule: modules({ "/empty.js": {} }),
		});

		expect(registration).toEqual({
			manifest: { id: "acme.empty" },
			source: "external",
			definitions: {},
		});
	});

	it("loads none when main can't list them", async () => {
		const registrations = await externalPluginRegistrations({
			request: async () => {
				throw new Error("no handler");
			},
			logger: { error: vi.fn() },
		});

		expect(registrations).toEqual([]);
	});
});
