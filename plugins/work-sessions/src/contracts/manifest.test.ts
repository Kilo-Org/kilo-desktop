import { describe, expect, it } from "vitest";

import { discoverPlugins, KERNEL_CONTEXT_KEYS, KERNEL_DEFINITIONS } from "@kilo-desktop/kernel";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS, toolWireName } from "@kilo-desktop/plugin-core/contracts";
import shellManifest from "@kilo-desktop/plugin-shell/plugin.json";
import { SHELL_DEFINITIONS } from "@kilo-desktop/plugin-shell/contracts";

import manifest from "../../plugin.json";
import {
	OPEN_WORK_SESSION_TOOL_KEY,
	OPEN_WORK_SESSION_TOOL_NAME,
	WORK_SESSIONS_DEFINITIONS,
} from "./index";

describe("kilo.work-sessions manifest", () => {
	const discover = () =>
		discoverPlugins(
			[
				{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
				{ manifest: shellManifest, definitions: SHELL_DEFINITIONS },
				{ manifest, definitions: WORK_SESSIONS_DEFINITIONS },
			],
			{ kernelDefinitions: KERNEL_DEFINITIONS, kernelContextKeys: KERNEL_CONTEXT_KEYS },
		);

	it("agrees with its contracts, the kernel's, kilo.core's and kilo.shell's", () => {
		expect(discover().issues).toEqual([]);
	});

	it("asks before its agent tool opens a session, and keeps it from external apps", () => {
		const [tool] = manifest.contributes.extensions["kilo.core/tool"];

		expect(`${manifest.id}/${tool!.id}`).toBe(OPEN_WORK_SESSION_TOOL_KEY);
		expect(toolWireName(OPEN_WORK_SESSION_TOOL_KEY)).toBe(OPEN_WORK_SESSION_TOOL_NAME);
		expect(tool).toMatchObject({ approval: "ask", external: false });
	});

	it("resolves each collection's entity, and owns the file and URL types", () => {
		const { entities } = discover();

		expect(entities.get("kilo.work-sessions/workspace")?.collection).toBe(
			"kilo.work-sessions/workspaces",
		);
		expect(entities.get("kilo.work-sessions/work-session")?.collection).toBe(
			"kilo.work-sessions/work-sessions",
		);
		expect(entities.get("kilo.work-sessions/pane")?.collection).toBe("kilo.work-sessions/panes");
		expect(entities.get("kilo.work-sessions/file")).toMatchObject({
			owner: "kilo.work-sessions",
		});
		expect(entities.get("kilo.work-sessions/file")?.collection).toBeUndefined();
		expect(entities.get("kilo.work-sessions/url")?.collection).toBeUndefined();
	});
});
