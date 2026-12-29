import { vi } from "vitest";

import {
	type DomainObjectMethodImpls,
	type DomainObjectProvider,
	KernelOs,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { CHAT_DEFINITIONS, Composer } from "@kilo-desktop/plugin-chat/contracts";
import chatManifest from "@kilo-desktop/plugin-chat/plugin.json";
import { renderWorkSessions, workspace } from "@kilo-desktop/plugin-work-sessions/testing";

import manifest from "../../plugin.json";
import { ACTIVITY_DEFINITIONS, type ActivityState, Tasks } from "../contracts";
import { activityWebEntry } from "../web";

export async function renderActivity(
	initial: Partial<ActivityState> = {},
	{ chat = true, workspaces = ["Example App", "Website"] } = {},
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
	};
	let tasks!: DomainObjectProvider<typeof Tasks>;
	const { host } = await renderWorkSessions({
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
		methods,
		openExternal,
		startChat,
		update: (next: Partial<ActivityState>) => tasks.setState({ ...tasks.state, ...next }),
		command: (id: string) => host.renderer.commands.execute(`kilo.activity/${id}`),
	};
}
