import { describe, expect, it } from "vitest";

import { discoverPlugins, KERNEL_CONTEXT_KEYS, KERNEL_DEFINITIONS } from "@kilo-desktop/kernel";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS } from "@kilo-desktop/plugin-core/contracts";
import shellManifest from "@kilo-desktop/plugin-shell/plugin.json";
import { SHELL_DEFINITIONS } from "@kilo-desktop/plugin-shell/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";
import { WORK_SESSIONS_DEFINITIONS } from "@kilo-desktop/plugin-work-sessions/contracts";

import manifest from "../../plugin.json";
import {
	DESKTOP_ARRANGEMENT_ID,
	DESKTOP_COMMANDS,
	DESKTOP_LAYOUT_FLAG,
	DESKTOP_PLUGIN_ID,
	WORK_SESSION_DESKTOP_DEFINITIONS,
} from "./index";

describe("kilo.work-session-desktop manifest", () => {
	const discover = () =>
		discoverPlugins(
			[
				{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
				{ manifest: shellManifest, definitions: SHELL_DEFINITIONS },
				{ manifest: workSessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS },
				{ manifest, definitions: WORK_SESSION_DESKTOP_DEFINITIONS },
			],
			{ kernelDefinitions: KERNEL_DEFINITIONS, kernelContextKeys: KERNEL_CONTEXT_KEYS },
		);

	it("agrees with its contracts and those of the kernel and kilo.work-sessions", () => {
		expect(discover().issues).toEqual([]);
	});

	it("contributes the desktop pane arrangement, commands and flag", () => {
		const plugin = discover().plugins.find((entry) => entry.manifest.id === DESKTOP_PLUGIN_ID)!;
		const extensions = plugin.manifest.contributes!.extensions!;
		expect(extensions["kernel/flag"]).toEqual([
			expect.objectContaining({ id: DESKTOP_LAYOUT_FLAG, default: false }),
		]);
		expect(extensions["kernel/command"]?.map((entry) => entry.id)).toEqual([
			DESKTOP_COMMANDS.toggle,
			"background-dots",
			"background-aurora",
			"background-horizon",
			"background-workspace",
		]);
		const arrangements = extensions["kilo.work-sessions/pane-arrangement"]!;
		expect(arrangements).toHaveLength(1);
		expect(`${DESKTOP_PLUGIN_ID}/${arrangements[0]!.id}`).toBe(DESKTOP_ARRANGEMENT_ID);
	});
});
