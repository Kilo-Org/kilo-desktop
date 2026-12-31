import { vi } from "vitest";

import {
	type DomainObjectMethodImpls,
	type DomainObjectProvider,
	KernelOs,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import type { ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import type { WorkSession } from "@kilo-desktop/plugin-work-sessions/contracts";
import { CHAT_DEFINITIONS, Composer } from "@kilo-desktop/plugin-chat/contracts";
import chatManifest from "@kilo-desktop/plugin-chat/plugin.json";
import { renderWorkSessions, workspace } from "@kilo-desktop/plugin-work-sessions/testing";

import manifest from "../../plugin.json";
import { ACTIVITY_DEFINITIONS, type ActivityState, Tasks } from "../contracts";
import { activityWebEntry } from "../web";

type Methods = DomainObjectMethodImpls<typeof Tasks>;
/** A 1×1 PNG. */
export const PIXEL =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export async function renderActivity(
	initial: Partial<ActivityState> = {},
	{
		chat = true,
		workspaces = ["Example App", "Website"],
		workSessions = [],
		chats = [],
		localStorage = {},
	}: {
		readonly chat?: boolean;
		readonly workspaces?: readonly string[];
		readonly workSessions?: readonly WorkSession[];
		readonly chats?: readonly ChatSummary[];
		readonly localStorage?: Record<string, string>;
	} = {},
) {
	const startChat = vi.fn<DomainObjectMethodImpls<typeof Composer>["startChat"]>(() => ({
		workSessionId: "wses_1",
	}));
	const composer: DomainObjectMethodImpls<typeof Composer> = {
		focus: () => {},
		insert: () => {},
		insertMention: () => {},
		startChat,
	};
	const chatPlugin = {
		manifest: chatManifest,
		definitions: CHAT_DEFINITIONS,
		web: {
			register(sdk: PluginSdk) {
				sdk.domainObjects.provide(Composer, () => ({
					initialState: { focusedWorkSessionId: null },
					methods: composer,
				}));
			},
		},
	};
	const openExternal = vi.fn((_url: string) => true);
	const methods = {
		connect: vi.fn(),
		disconnect: vi.fn(),
		refresh: vi.fn(),
		cancel: vi.fn(),
		setBackgroundChecks: vi.fn(),
		clear: vi.fn(),
		setWorkspace: vi.fn(),
		addTask: vi.fn<Methods["addTask"]>(() => ({ id: "added" })),
		remove: vi.fn<Methods["remove"]>(() => ({})),
		readAttachment: vi.fn<Methods["readAttachment"]>(() => ({
			name: "menu.png",
			mime: "image/png",
			data: PIXEL,
		})),
		revealAttachment: vi.fn(),
		markRead: vi.fn<Methods["markRead"]>(),
		startTask: vi.fn(),
		snooze: vi.fn(),
		unsnooze: vi.fn(),
		setArchived: vi.fn(),
	};
	let tasks!: DomainObjectProvider<typeof Tasks>;
	const { host, window } = await renderWorkSessions({
		workSessions,
		chats,
		localStorage,
		workspaces: workspaces.map((name) => workspace(name, name)),
		activeWorkspaceId: workspaces.at(-1) ?? null,
		flags: { activity: true },
		beforeRender(main) {
			main.kernelSdk.domainObjects.provide(KernelOs, () => ({
				initialState: {},
				methods: {
					openExternal: ({ url }) => openExternal(url),
					showItemInFolder: () => {},
					showLogs: () => ({ revealed: true }),
					logFilePath: () => "/logs/main.log",
				},
			}));
		},
		guests: [
			...(chat ? [chatPlugin] : []),
			{
				manifest,
				definitions: ACTIVITY_DEFINITIONS,
				web: activityWebEntry,
				main: {
					register(sdk: PluginSdk) {
						tasks = sdk.domainObjects.provide(Tasks, () => ({
							initialState: {
								signedIn: true,
								sources: [
									{ source: "slack", status: "disconnected", scopes: [] },
									{ source: "jira", status: "disconnected", scopes: [] },
									{ source: "github", status: "disconnected", scopes: [] },
								],
								cards: [],
								runs: [],
								background: { enabled: false },
								snoozed: {},
								...initial,
							},
							methods,
						}));
					},
				},
			},
		],
	});
	return {
		host,
		window,
		methods,
		openExternal,
		startChat,
		update: (next: Partial<ActivityState>) => tasks.setState({ ...tasks.state, ...next }),
		command: (id: string) => host.renderer.commands.execute(`kilo.activity/${id}`),
	};
}
