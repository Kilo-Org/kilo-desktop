import { describe, expect, it } from "vitest";

import type { UserPluginRecord } from "@kilo-desktop/kernel";

import { userPluginStatus, mergeKernelFacts } from "./plugin-status";

function record(overrides: Partial<UserPluginRecord> = {}): UserPluginRecord {
	return {
		folder: "hello",
		id: "acme.hello",
		hash: "abc",
		status: "ready",
		approved: true,
		loaded: true,
		...overrides,
	};
}

const none = { errors: [] };

describe("userPluginStatus", () => {
	it("says why a plugin can't load before the kernel ever sees it", () => {
		expect(
			userPluginStatus(record({ status: "invalid", message: "No plugin.json" }), none, true),
		).toEqual({
			label: "Can't load",
			kind: "problem",
			message: "No plugin.json",
		});
		expect(
			userPluginStatus(record({ status: "failed", message: "boom" }), none, true),
		).toMatchObject({
			label: "Failed to load",
			message: "boom",
		});
	});

	it("says what happens at the next launch for a plugin that isn't loaded", () => {
		expect(userPluginStatus(record({ loaded: false }), none, true).label).toBe(
			"Starts after restart",
		);
		expect(userPluginStatus(record({ loaded: false, approved: false }), none, true).label).toBe(
			"Disabled",
		);
	});

	it("follows the kernel once the plugin is loaded", () => {
		expect(userPluginStatus(record(), { state: "active", errors: [] }, true)).toEqual({
			label: "Active",
			kind: "active",
		});
		expect(userPluginStatus(record(), { state: "disabled", errors: [] }, true).label).toBe(
			"Turned off in Diagnostics",
		);
		expect(userPluginStatus(record(), { state: "activating", errors: [] }, true).label).toBe(
			"Starting",
		);
	});

	it("reports a plugin that loaded but failed to start, with the kernel's reason", () => {
		expect(
			userPluginStatus(record(), { state: "failed", errors: ["register() threw: nope"] }, true),
		).toEqual({ label: "Failed to start", kind: "problem", message: "register() threw: nope" });
		expect(
			userPluginStatus(record(), { state: "unresolved", errors: ["Needs kilo.ghost"] }, true),
		).toMatchObject({ label: "Can't start", message: "Needs kilo.ghost" });
	});

	it("says an active plugin whose permission was withdrawn stops after a restart", () => {
		expect(
			userPluginStatus(record({ approved: false }), { state: "active", errors: [] }, true).label,
		).toBe("Stops after restart");
	});

	it("follows the Allow plugins switch", () => {
		expect(userPluginStatus(record({ loaded: false }), none, false).label).toBe("Disabled");
		expect(userPluginStatus(record(), { state: "active", errors: [] }, false).label).toBe(
			"Stops after restart",
		);
	});
});

describe("mergeKernelFacts", () => {
	it("lets this window's failure win over main's active state", () => {
		expect(
			mergeKernelFacts(
				{ state: "active", errors: [] },
				{ state: "failed", errors: ["Activation failed: boom"] },
			),
		).toEqual({ state: "failed", errors: ["Activation failed: boom"] });
		expect(
			mergeKernelFacts({ state: "active", errors: [] }, { state: "unresolved", errors: [] }).state,
		).toBe("unresolved");
	});

	it("keeps main's state while the window agrees or doesn't know the plugin", () => {
		expect(
			mergeKernelFacts({ state: "active", errors: [] }, { state: "active", errors: [] }),
		).toEqual({ state: "active", errors: [] });
		expect(mergeKernelFacts({ state: "failed", errors: ["main"] }, { errors: [] })).toEqual({
			state: "failed",
			errors: ["main"],
		});
	});

	it("collects both kernels' errors, main's first and without repeats", () => {
		expect(
			mergeKernelFacts(
				{ state: "failed", errors: ["main", "shared"] },
				{ state: "failed", errors: ["shared", "window"] },
			).errors,
		).toEqual(["main", "shared", "window"]);
	});
});
