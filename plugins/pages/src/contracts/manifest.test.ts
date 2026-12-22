import { describe, expect, it } from "vitest";

import { discoverPlugins, KERNEL_CONTEXT_KEYS, KERNEL_DEFINITIONS } from "@kilo-desktop/kernel";
import chatManifest from "@kilo-desktop/plugin-chat/plugin.json";
import { CHAT_DEFINITIONS } from "@kilo-desktop/plugin-chat/contracts";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS } from "@kilo-desktop/plugin-core/contracts";
import shellManifest from "@kilo-desktop/plugin-shell/plugin.json";
import { SHELL_DEFINITIONS } from "@kilo-desktop/plugin-shell/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";
import { WORK_SESSIONS_DEFINITIONS } from "@kilo-desktop/plugin-work-sessions/contracts";

import manifest from "../../plugin.json";
import {
	PAGES_DEFINITIONS,
	PAGES_MCP_TOOLS,
	PAGES_PLUGIN_ID,
	PAGES_PUBLISH_ACTION_ID,
	PAGES_TOOL_RENDERER_ID,
} from "./index";

describe("kilo.pages manifest", () => {
	const discover = () =>
		discoverPlugins(
			[
				{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
				{ manifest: shellManifest, definitions: SHELL_DEFINITIONS },
				{ manifest: workSessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS },
				{ manifest: chatManifest, definitions: CHAT_DEFINITIONS },
				{ manifest, definitions: PAGES_DEFINITIONS },
			],
			{ kernelDefinitions: KERNEL_DEFINITIONS, kernelContextKeys: KERNEL_CONTEXT_KEYS },
		);

	it("agrees with its contracts and those of the kernel and kilo.chat", () => {
		expect(discover().issues).toEqual([]);
	});

	it("contributes a kilo.chat/tool-renderer matching the Pages MCP tools", () => {
		const plugin = discover().plugins.find((entry) => entry.manifest.id === PAGES_PLUGIN_ID);
		expect(plugin?.manifest.contributes?.extensions?.["kilo.chat/tool-renderer"]).toEqual([
			{
				id: PAGES_TOOL_RENDERER_ID,
				mcpTools: [...PAGES_MCP_TOOLS],
			},
		]);
	});

	it("contributes a Publish to Pages kilo.chat/message-action scoped to create_page", () => {
		const plugin = discover().plugins.find((entry) => entry.manifest.id === PAGES_PLUGIN_ID);
		expect(plugin?.manifest.contributes?.extensions?.["kilo.chat/message-action"]).toEqual([
			{
				id: PAGES_PUBLISH_ACTION_ID,
				title: "Publish to Pages",
				mcp: {
					urls: ["https://pages-dev.kiloapps.io/mcp", "https://draft.quill.pub/mcp"],
					tools: ["create_page"],
				},
			},
		]);
	});
});
