import type nodeModule from "node:module";

import { describe, expect, it, vi } from "vitest";

const registerHooks = vi.hoisted(() => vi.fn());

vi.mock("node:module", async (importOriginal) => {
	const actual = await importOriginal<{ default: typeof nodeModule }>();
	return { ...actual, default: { ...actual.default, registerHooks } };
});

const { loadPluginModulesFrom } = await import("./user-plugin-modules.js");

describe("loadPluginModulesFrom", () => {
	it("fails closed: no plugin loads until the hooks are installed, so none is read from disk", () => {
		registerHooks.mockImplementationOnce(() => {
			throw new Error("Hooks are unavailable.");
		});

		expect(() => loadPluginModulesFrom("/plugins/first", new Map())).toThrow(
			"Hooks are unavailable.",
		);
		expect(() => loadPluginModulesFrom("/plugins/second", new Map())).not.toThrow();
		expect(registerHooks).toHaveBeenCalledTimes(2);

		loadPluginModulesFrom("/plugins/third", new Map());
		expect(registerHooks).toHaveBeenCalledTimes(2);
	});
});
