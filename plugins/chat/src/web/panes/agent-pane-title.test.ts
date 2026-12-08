import { describe, expect, it, vi } from "vitest";

import {
	definePlugin,
	type DomainObjectProvider,
	type DomainObjectState,
} from "@kilo-desktop/kernel";
import { createTestKernelPair } from "@kilo-desktop/kernel/testing";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { Chats, CORE_DEFINITIONS, type ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import type { PaneTitleSource } from "@kilo-desktop/plugin-work-sessions/contracts";

import { chatPaneObject } from "../../contracts";
import { chat } from "../../main/test-boot";
import { agentPane } from "../../test/fake-work-sessions";
import { agentPaneTitle, createAgentPaneTitleSource } from "./agent-pane-title";

type ChatsState = DomainObjectState<typeof Chats>;

function chatsState(chats: readonly ChatSummary[], ready = true): ChatsState {
	return {
		ready,
		chats: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
		declinedSignInTools: [],
	};
}

describe("agentPaneTitle", () => {
	it("returns the chat title for a named chat and trims surrounding whitespace", () => {
		const state = chatsState([chat("ses_a", { title: "  Fix login \n" })]);
		const pane = agentPane({ object: chatPaneObject("ses_a"), title: "Agent" });
		expect(agentPaneTitle(state, pane)).toBe("Fix login");
	});

	it("keeps the numbered agent fallback for drafts, untitled chats, and Kilo's default timestamp", () => {
		const state = chatsState([
			chat("ses_blank", { title: "   " }),
			chat("ses_default", { title: "New session - 2026-12-04T21:14:43.316Z" }),
		]);
		expect(agentPaneTitle(state, agentPane({ title: "Agent 2", ordinal: 2 }))).toBeUndefined();
		expect(agentPaneTitle(null, agentPane({ title: "Agent", ordinal: 1 }))).toBeUndefined();
		expect(
			agentPaneTitle(
				state,
				agentPane({ object: chatPaneObject("ses_blank"), title: "Agent 2", ordinal: 2 }),
			),
		).toBeUndefined();
		expect(
			agentPaneTitle(
				state,
				agentPane({ object: chatPaneObject("ses_default"), title: "Agent 3", ordinal: 3 }),
			),
		).toBeUndefined();
		expect(
			agentPaneTitle(
				state,
				agentPane({
					object: chatPaneObject("ses_default"),
					title: "New session - 2026-12-04T21:14:43.316Z",
					ordinal: 2,
				}),
			),
		).toBe("Agent 2");
	});

	it("returns undefined while Chats is absent, not ready, or missing the chat, except replacing timestamp placeholders", () => {
		const pane = agentPane({ object: chatPaneObject("ses_a"), title: "Agent" });
		const adoptedDefault = agentPane({
			object: chatPaneObject("ses_a"),
			title: "New session - 2026-12-04T21:14:43.316Z",
			ordinal: 1,
		});
		expect(agentPaneTitle(null, pane)).toBeUndefined();
		expect(
			agentPaneTitle(chatsState([chat("ses_a", { title: "Fix login" })], false), pane),
		).toBeUndefined();
		expect(agentPaneTitle(chatsState([], true), pane)).toBeUndefined();
		expect(agentPaneTitle(null, adoptedDefault)).toBe("Agent");
		expect(agentPaneTitle(chatsState([], true), adoptedDefault)).toBe("Agent");
	});
});

describe("createAgentPaneTitleSource", () => {
	it("follows live chat renames and stops notifying after unsubscribe", async () => {
		let provider: DomainObjectProvider<typeof Chats> | undefined;
		let source!: PaneTitleSource;
		const chatManifest = {
			manifestVersion: 1 as const,
			id: "kilo.chat",
			displayName: "Chat",
			version: "1.0.0",
			web: "./web.js",
			requires: { "kilo.core/chats": "optional" as const },
		};
		const pair = await createTestKernelPair({
			main: [
				{
					manifest: coreManifest,
					definitions: CORE_DEFINITIONS,
					entry: definePlugin({
						register(sdk) {
							provider = sdk.domainObjects.provide(Chats, () => ({
								initialState: chatsState([chat("ses_a", { title: "" })]),
								methods: {} as never,
							}));
						},
					}),
				},
			],
			renderer: [
				{
					manifest: coreManifest,
					definitions: CORE_DEFINITIONS,
				},
				{
					manifest: chatManifest,
					entry: definePlugin({
						register(sdk) {
							source = createAgentPaneTitleSource(sdk);
						},
					}),
				},
			],
		});

		const pane = agentPane({ object: chatPaneObject("ses_a"), title: "Agent" });
		expect(source.get(pane)).toBeUndefined();

		const listener = vi.fn();
		const unsubscribe = source.subscribe(listener);
		provider!.setState(chatsState([chat("ses_a", { title: "Fix login" })]));

		await vi.waitFor(() => expect(source.get(pane)).toBe("Fix login"));
		expect(listener).toHaveBeenCalled();

		listener.mockClear();
		unsubscribe();
		provider!.setState(chatsState([chat("ses_a", { title: "Renamed again" })]));
		await vi.waitFor(() => expect(source.get(pane)).toBe("Renamed again"));
		expect(listener).not.toHaveBeenCalled();

		await pair.main.stop();
	});
});
