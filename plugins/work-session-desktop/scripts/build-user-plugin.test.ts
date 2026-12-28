import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { discoverPlugins, KERNEL_CONTEXT_KEYS, KERNEL_DEFINITIONS } from "@kilo-desktop/kernel";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS } from "@kilo-desktop/plugin-core/contracts";
import shellManifest from "@kilo-desktop/plugin-shell/plugin.json";
import { SHELL_DEFINITIONS } from "@kilo-desktop/plugin-shell/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";
import { WORK_SESSIONS_DEFINITIONS } from "@kilo-desktop/plugin-work-sessions/contracts";

import bundledManifest from "../plugin.json";
import { buildUserPlugin, buildUserPluginManifest, WEB_SHARED } from "./build-user-plugin";
import { DESKTOP_ARRANGEMENT_ID, DESKTOP_PLUGIN_ID } from "./user-plugin/contracts";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("anaconda.work-session-desktop user-plugin build", () => {
	it("rewrites the manifest to a valid, ungated standalone user plugin", () => {
		const userManifest = buildUserPluginManifest(bundledManifest);

		expect(userManifest["id"]).toBe(DESKTOP_PLUGIN_ID);
		expect(String(userManifest["id"]).startsWith("kilo.")).toBe(false);
		expect(userManifest["engines"]).toEqual({ "kilo-desktop": "^1.0" });
		expect(userManifest["web"]).toBe("./web.js");

		const discovered = discoverPlugins(
			[
				{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
				{ manifest: shellManifest, definitions: SHELL_DEFINITIONS },
				{ manifest: workSessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS },
				{ manifest: userManifest, definitions: {} },
			],
			{ kernelDefinitions: KERNEL_DEFINITIONS, kernelContextKeys: KERNEL_CONTEXT_KEYS },
		);

		expect(discovered.issues).toEqual([]);
		const plugin = discovered.plugins.find((entry) => entry.manifest.id === DESKTOP_PLUGIN_ID);
		expect(plugin).toBeDefined();
		expect(plugin!.manifest.contributes?.extensions?.["kernel/flag"]).toBeUndefined();

		const arrangements = plugin!.manifest.contributes?.extensions?.[
			"kilo.work-sessions/pane-arrangement"
		] as Array<{ id: string; when?: unknown }>;
		expect(arrangements).toHaveLength(1);
		expect(`${DESKTOP_PLUGIN_ID}/${arrangements[0]!.id}`).toBe(DESKTOP_ARRANGEMENT_ID);
		expect(arrangements[0]!.when).toBeUndefined();

		const commands = plugin!.manifest.contributes?.extensions?.["kernel/command"] as Array<{
			id: string;
			when?: { all?: string[]; none?: string[] };
		}>;
		expect(commands[0]!.when).toEqual({
			all: ["kilo.work-sessions/workSessionActive"],
			none: ["kernel/secondaryWindow"],
		});
	});

	it("builds web.js (only shared externals), layered web.css, and a valid zip archive", async () => {
		const { outDir, zipPath, zipBytes } = await buildUserPlugin();

		expect(outDir).toBe(path.join(pluginRoot, "dist/user-plugin"));
		expect(zipBytes).toBeGreaterThan(0);

		const webJs = await readFile(path.join(outDir, "web.js"), "utf8");
		const specifiers = [...webJs.matchAll(/^import\s+[^"']*from\s+"([^"]+)";$/gm)].map(
			(match) => match[1]!,
		);
		expect(specifiers.length).toBeGreaterThan(0);
		for (const specifier of specifiers) {
			expect(WEB_SHARED).toContain(specifier);
		}
		expect(webJs).toContain(DESKTOP_ARRANGEMENT_ID);
		expect(webJs).not.toContain('"kilo.work-session-desktop');
		expect(webJs).toContain("./web.css");
		expect(webJs).not.toContain("data:text/css");
		expect(webJs).not.toContain("jsxDEV");

		const webCss = await readFile(path.join(outDir, "web.css"), "utf8");
		expect(webCss).toContain("@layer utilities");
		expect(webCss).toContain(".cursor-nwse-resize");
		expect(webCss).toContain(".pane-edge");
		expect(webCss).toContain("group-has-\\[iframe\\]\\/desktop-body\\:block");
		expect(webCss).not.toContain("@layer base");

		const zip = await readFile(zipPath);
		expect(zip[0]).toBe(0x50);
		expect(zip[1]).toBe(0x4b);
		expect(zip[2]).toBe(0x03);
		expect(zip[3]).toBe(0x04);
		expect(zip.toString("latin1")).toContain(`${DESKTOP_PLUGIN_ID}/plugin.json`);
		expect(zip.toString("latin1")).toContain(`${DESKTOP_PLUGIN_ID}/web.js`);
		expect(zip.toString("latin1")).toContain(`${DESKTOP_PLUGIN_ID}/web.css`);
	});
});
