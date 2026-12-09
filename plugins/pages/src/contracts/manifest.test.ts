import { describe, expect, it } from "vitest";

import { discoverPlugins, KERNEL_CONTEXT_KEYS, KERNEL_DEFINITIONS } from "@kilo-desktop/kernel";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS } from "@kilo-desktop/plugin-core/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";
import { WORK_SESSIONS_DEFINITIONS } from "@kilo-desktop/plugin-work-sessions/contracts";

import manifest from "../../plugin.json";
import {
	PAGES_DAEMON_KEY,
	PAGES_DEFINITIONS,
	PAGES_OPEN_COMMAND,
	PAGES_PANE_KIND,
	PAGES_PLUGIN_ID,
} from "./index.js";

describe("kilo.pages manifest", () => {
	const discover = () =>
		discoverPlugins(
			[
				{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
				{ manifest: workSessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS },
				{ manifest, definitions: PAGES_DEFINITIONS },
			],
			{ kernelDefinitions: KERNEL_DEFINITIONS, kernelContextKeys: KERNEL_CONTEXT_KEYS },
		);

	it("agrees with its contracts and those of the kernel, kilo.core and kilo.work-sessions", () => {
		expect(discover().issues.filter((issue) => issue.pluginId === PAGES_PLUGIN_ID)).toEqual([]);
	});

	const contributions = (point: `${string}/${string}`) =>
		discover().plugins.find((plugin) => plugin.manifest.id === PAGES_PLUGIN_ID)!.manifest
			.contributes!.extensions![point]!;

	const keys = (point: `${string}/${string}`) =>
		contributions(point).map((entry) => `${PAGES_PLUGIN_ID}/${String(entry.id)}`);

	it("contributes its daemon, pane kind, command, MCP server and server env", () => {
		expect(keys("kernel/daemon")).toEqual([PAGES_DAEMON_KEY]);
		expect(keys("kilo.work-sessions/pane-kind")).toEqual([PAGES_PANE_KIND]);
		expect(keys("kernel/command")).toEqual([PAGES_OPEN_COMMAND]);
		expect(keys("kilo.core/mcp-server")).toEqual(["kilo.pages/pages-local"]);
		expect(keys("kilo.core/server-env")).toEqual(["kilo.pages/pages"]);
	});

	it("still loads when kilo.core and kilo.work-sessions are absent (all requires are optional)", () => {
		const result = discoverPlugins([{ manifest, definitions: PAGES_DEFINITIONS }], {
			kernelDefinitions: KERNEL_DEFINITIONS,
			kernelContextKeys: KERNEL_CONTEXT_KEYS,
		});
		expect(result.plugins.map((plugin) => plugin.manifest.id)).toEqual([PAGES_PLUGIN_ID]);
	});
});
