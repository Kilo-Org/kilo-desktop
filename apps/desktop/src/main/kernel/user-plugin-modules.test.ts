import { describe, expect, it } from "vitest";

import { createPluginModuleHooks, sharedModuleSource } from "./user-plugin-modules.js";

const REGISTRY = Symbol.for("kilo-desktop.plugin-shared-modules");

async function importEsm(source: string): Promise<Record<string, unknown>> {
	const url = `data:text/javascript;base64,${Buffer.from(source, "utf8").toString("base64")}`;
	return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
}

describe("sharedModuleSource", () => {
	it("re-exports a shared instance's named, reserved-word, and default exports", async () => {
		const exports = {
			z: { marker: "z" },
			object: () => {},
			catch: () => "caught",
			enum: () => "enum",
			null: () => null,
			default: { marker: "default" },
			"not-an-id": 1,
		};
		const source = sharedModuleSource("zod", exports);

		expect(source).toContain('globalThis[Symbol.for("kilo-desktop.plugin-shared-modules")]["zod"]');
		expect(source).not.toContain("not-an-id");

		const previous = (globalThis as Record<symbol, unknown>)[REGISTRY];
		(globalThis as Record<symbol, unknown>)[REGISTRY] = { zod: exports };
		try {
			const loaded = await importEsm(source);
			expect(loaded.default).toBe(exports.default);
			expect(loaded.z).toBe(exports.z);
			expect(loaded.object).toBe(exports.object);
			expect(loaded.catch).toBe(exports.catch);
			expect(loaded.enum).toBe(exports.enum);
			expect(loaded.null).toBe(exports.null);
		} finally {
			(globalThis as Record<symbol, unknown>)[REGISTRY] = previous;
		}
	});
});

describe("createPluginModuleHooks", () => {
	const root = "file:///plugins/hello/";
	const files = new Map([
		["main.js", new TextEncoder().encode("export default {};")],
		["lib/util.js", new TextEncoder().encode("export const x = 1;")],
	]);
	const hooks = createPluginModuleHooks([{ root, files }]);
	const fromApp = () => ({ url: "file:///app/next.js" });
	const loadFromDisk = () => ({ format: "module", source: "from disk" });

	it("leaves the app's own imports alone", () => {
		expect(hooks.resolve("electron", "file:///app/main.js", fromApp)).toEqual(fromApp());
		expect(hooks.load("file:///app/main.js", loadFromDisk)).toEqual(loadFromDisk());
	});

	it("short-circuits host imports of a plugin's approved entry URLs without touching disk", () => {
		expect(hooks.resolve(`${root}main.js?v=abc`, "file:///app/user-plugins.js", fromApp)).toEqual({
			url: `${root}main.js?v=abc`,
			shortCircuit: true,
		});
		expect(() =>
			hooks.resolve(`${root}unapproved.js`, "file:///app/user-plugins.js", fromApp),
		).toThrow(/approved files/);
		expect(() =>
			hooks.resolve(`${root}../other/main.js`, "file:///app/user-plugins.js", fromApp),
		).toThrow(/approved files/);
	});

	it("resolves a plugin's own approved files and shared modules", () => {
		expect(hooks.resolve("./lib/util.js", `${root}main.js`, fromApp)).toEqual({
			url: `${root}lib/util.js`,
			shortCircuit: true,
		});
		expect(hooks.resolve("./lib/util.js", `${root}main.js?v=abc`, fromApp)).toEqual({
			url: `${root}lib/util.js?v=abc`,
			shortCircuit: true,
		});
		expect(hooks.resolve("zod", `${root}main.js`, fromApp)).toEqual({
			url: "kilo-plugin-shared:zod",
			shortCircuit: true,
		});
		expect(hooks.resolve("node:fs", `${root}main.js`, fromApp)).toEqual(fromApp());
	});

	it("loads plugin modules from the approved bytes, never from disk", () => {
		const loaded = hooks.load(`${root}main.js?v=abc`, loadFromDisk) as { source: Uint8Array };

		expect(new TextDecoder().decode(loaded.source)).toBe("export default {};");
		expect(() => hooks.load(`${root}written-later.js`, loadFromDisk)).toThrow(/approved files/);
	});

	it("refuses every module of a revoked plugin rather than reading it from disk", () => {
		const revoked = createPluginModuleHooks([{ root, files: new Map() }]);

		expect(() => revoked.resolve("./lib/util.js", `${root}main.js`, fromApp)).toThrow(
			/approved files/,
		);
		expect(() => revoked.load(`${root}main.js`, loadFromDisk)).toThrow(/approved files/);
	});

	it("loads valid ESM for every real shared module", async () => {
		const previous = (globalThis as Record<symbol, unknown>)[REGISTRY];
		const zod = await import("zod");
		const kernel = await import("@kilo-desktop/kernel");
		(globalThis as Record<symbol, unknown>)[REGISTRY] = {
			zod,
			"@kilo-desktop/kernel": kernel,
		};
		try {
			for (const [specifier, expected] of [
				["zod", zod],
				["@kilo-desktop/kernel", kernel],
			] as const) {
				const loaded = hooks.load(`kilo-plugin-shared:${specifier}`, loadFromDisk) as {
					source: string;
				};
				const mod = await importEsm(loaded.source);
				expect(mod).toMatchObject(
					specifier === "zod" ? { z: expected.z } : { definePlugin: expected.definePlugin },
				);
			}
		} finally {
			(globalThis as Record<symbol, unknown>)[REGISTRY] = previous;
		}
	});

	it.each([
		["a file the digest skipped", "./node_modules/dep/index.js", /approved files/],
		["a file outside the plugin", "../other/main.js", /own files/],
		["a package it didn't bundle", "left-pad", /own files/],
	])("refuses %s", (_case, specifier, message) => {
		expect(() => hooks.resolve(specifier, `${root}main.js`, fromApp)).toThrow(message);
	});
});
