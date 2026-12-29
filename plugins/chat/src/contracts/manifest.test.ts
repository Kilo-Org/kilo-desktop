import { describe, expect, it } from "vitest";

import { discoverPlugins, KERNEL_CONTEXT_KEYS, KERNEL_DEFINITIONS } from "@kilo-desktop/kernel";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS, toolWireName } from "@kilo-desktop/plugin-core/contracts";
import shellManifest from "@kilo-desktop/plugin-shell/plugin.json";
import { SHELL_DEFINITIONS } from "@kilo-desktop/plugin-shell/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";
import { WORK_SESSIONS_DEFINITIONS } from "@kilo-desktop/plugin-work-sessions/contracts";

import manifest from "../../plugin.json";
import {
	AGENT_PANE_KIND,
	CHAT_COMMANDS,
	CHAT_DEFINITIONS,
	CHAT_PLUGIN_ID,
	CHAT_TELEMETRY_EVENTS,
	Composer,
	ComposerBanner,
	COMPOSER_FOCUSED_KEY,
	HTML_RENDER_TOOL_ID,
	HTML_RENDER_TOOL_NAME,
	MEDIA_PANE_KIND,
	OPEN_AGENT_TOOL_ID,
	OPEN_AGENT_TOOL_NAME,
	PEER_AGENT_TOOL_RENDERER_ID,
	PLAN_PANE_KIND,
	START_AGENT_PERMISSION_RENDERER_ID,
	START_AGENT_TOOL_ID,
	START_AGENT_TOOL_NAME,
	SUBAGENT_PANE_KIND,
	TranscriptItem,
} from "./index";

describe("kilo.chat manifest", () => {
	const discover = () =>
		discoverPlugins(
			[
				{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
				{ manifest: shellManifest, definitions: SHELL_DEFINITIONS },
				{ manifest: workSessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS },
				{ manifest, definitions: CHAT_DEFINITIONS },
			],
			{ kernelDefinitions: KERNEL_DEFINITIONS, kernelContextKeys: KERNEL_CONTEXT_KEYS },
		);

	it("agrees with its contracts, the kernel's, kilo.core's, kilo.shell's and kilo.work-sessions'", () => {
		expect(discover().issues).toEqual([]);
	});

	const contributions = (point: `${string}/${string}`) =>
		discover().plugins.find((plugin) => plugin.manifest.id === CHAT_PLUGIN_ID)!.manifest
			.contributes!.extensions![point]!;

	const keys = (point: `${string}/${string}`) =>
		contributions(point).map((entry) => `${CHAT_PLUGIN_ID}/${String(entry.id)}`);

	it("contributes the pane kinds, commands and telemetry events its contracts name", () => {
		expect(keys("kilo.work-sessions/pane-kind")).toEqual([
			AGENT_PANE_KIND,
			PLAN_PANE_KIND,
			SUBAGENT_PANE_KIND,
			MEDIA_PANE_KIND,
		]);
		expect(keys("kernel/command")).toEqual(Object.values(CHAT_COMMANDS));
		expect(contributions("kernel/telemetry-event").map((entry) => entry.id)).toEqual(
			Object.values(CHAT_TELEMETRY_EVENTS),
		);
		expect(COMPOSER_FOCUSED_KEY).toBe(`${CHAT_PLUGIN_ID}/${manifest.contextKeys[0]!.id}`);
	});

	it("starts work sessions with the agent pane", () => {
		expect(contributions("kilo.work-sessions/work-session-starter")).toEqual([
			expect.objectContaining({ id: "composer", paneKind: AGENT_PANE_KIND }),
		]);
		expect(contributions("kilo.work-sessions/work-session-action")).toEqual([
			expect.objectContaining({ id: "agents", placement: "end" }),
		]);
	});

	it("ranks the agents menu ahead of the layouts menu in the work session header", () => {
		const priorityOf = (pluginId: string, id: string): number =>
			(discover()
				.plugins.find((plugin) => plugin.manifest.id === pluginId)!
				.manifest.contributes!.extensions!["kilo.work-sessions/work-session-action"]!.find(
					(entry) => entry.id === id,
				)!.priority as number | undefined) ?? 0;
		expect(priorityOf(CHAT_PLUGIN_ID, "agents")).toBeGreaterThan(
			priorityOf(workSessionsManifest.id, "layouts"),
		);
	});

	it("places its /compact command in the / menu, and only there", () => {
		expect(contributions("kilo.chat/client-slash-command")).toEqual([
			expect.objectContaining({
				id: "compact",
				command: CHAT_COMMANDS.compact,
				name: "compact",
				aliases: ["smol", "condense"],
			}),
		]);
		const compact = contributions("kernel/command").find((entry) => entry.id === "compact");
		expect(compact).toMatchObject({ palette: false });
		expect(compact).not.toHaveProperty("keybinding");
	});

	it("names its desktop tools as Kilo calls them and sets peer-agent approval policies", () => {
		expect(keys("kilo.core/tool")).toEqual([
			`${CHAT_PLUGIN_ID}/${HTML_RENDER_TOOL_ID}`,
			`${CHAT_PLUGIN_ID}/${OPEN_AGENT_TOOL_ID}`,
			`${CHAT_PLUGIN_ID}/${START_AGENT_TOOL_ID}`,
		]);
		expect(toolWireName(`${CHAT_PLUGIN_ID}/${HTML_RENDER_TOOL_ID}`)).toBe(HTML_RENDER_TOOL_NAME);
		expect(toolWireName(`${CHAT_PLUGIN_ID}/${OPEN_AGENT_TOOL_ID}`)).toBe(OPEN_AGENT_TOOL_NAME);
		expect(toolWireName(`${CHAT_PLUGIN_ID}/${START_AGENT_TOOL_ID}`)).toBe(START_AGENT_TOOL_NAME);
		const tools = contributions("kilo.core/tool");
		expect(tools.find((entry) => entry.id === OPEN_AGENT_TOOL_ID)).toMatchObject({
			approval: "auto",
			external: false,
		});
		expect(tools.find((entry) => entry.id === START_AGENT_TOOL_ID)).toMatchObject({
			approval: "ask",
			external: false,
		});
		expect(contributions("kilo.chat/tool-renderer")).toContainEqual(
			expect.objectContaining({
				id: PEER_AGENT_TOOL_RENDERER_ID,
				tools: [
					`${CHAT_PLUGIN_ID}/${OPEN_AGENT_TOOL_ID}`,
					`${CHAT_PLUGIN_ID}/${START_AGENT_TOOL_ID}`,
				],
			}),
		);
		expect(contributions("kilo.chat/permission-renderer")).toEqual([
			expect.objectContaining({
				id: START_AGENT_PERMISSION_RENDERER_ID,
				tools: [`${CHAT_PLUGIN_ID}/${START_AGENT_TOOL_ID}`],
			}),
		]);
	});

	it("declares composer-banner, transcript-item, and composer model-switching contracts", () => {
		expect(ComposerBanner.id).toBe("kilo.chat/composer-banner");
		expect(TranscriptItem.id).toBe("kilo.chat/transcript-item");
		expect(manifest.extensionPoints.map((point) => point.id)).toContain("composer-banner");
		expect(manifest.extensionPoints.map((point) => point.id)).toContain("transcript-item");
		expect(Composer.state.parse({ focusedWorkSessionId: null })).toEqual({
			focusedWorkSessionId: null,
			activeModel: null,
			waitingOnModel: null,
		});
		expect(Composer.methods.selectModel).toBeDefined();
		expect(Composer.events?.["draft-chat-created"]).toBeDefined();
	});
});
