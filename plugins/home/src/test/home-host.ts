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
import { HOME_DEFINITIONS, type HomeState, Tasks } from "../contracts";
import { homeWebEntry } from "../web";

export async function renderHome(
	initial: Partial<HomeState> = {},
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
		clear: vi.fn(),
		setWorkspace: vi.fn(),
	};
	let tasks!: DomainObjectProvider<typeof Tasks>;
	const { host } = await renderWorkSessions({
		workspaces: workspaces.map((name) => workspace(name, name)),
		activeWorkspaceId: workspaces.at(-1) ?? null,
		flags: { "proactive-home": true },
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
				definitions: HOME_DEFINITIONS,
				web: homeWebEntry,
				main: {
					register(sdk: PluginSdk) {
						tasks = sdk.domainObjects.provide(Tasks, () => ({
							initialState: {
								signedIn: true,
								sources: [
									{ source: "slack", status: "disconnected", scopes: [] },
									{ source: "jira", status: "disconnected", scopes: [] },
								],
								cards: [],
								runs: [],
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
		update: (next: Partial<HomeState>) => tasks.setState({ ...tasks.state, ...next }),
		command: (id: string) => host.renderer.commands.execute(`kilo.home/${id}`),
	};
}
