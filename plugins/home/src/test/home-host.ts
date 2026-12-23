import { vi } from "vitest";

import { type DomainObjectProvider, KernelOs, type PluginSdk } from "@kilo-desktop/kernel";
import { renderWorkSessions } from "@kilo-desktop/plugin-work-sessions/testing";

import manifest from "../../plugin.json";
import { HOME_DEFINITIONS, type HomeState, Tasks } from "../contracts";
import { homeWebEntry } from "../web";

export async function renderHome(initial: Partial<HomeState> = {}) {
	const openExternal = vi.fn((_url: string) => true);
	const methods = {
		connect: vi.fn(),
		disconnect: vi.fn(),
		refresh: vi.fn(),
		cancel: vi.fn(),
		clear: vi.fn(),
	};
	let tasks!: DomainObjectProvider<typeof Tasks>;
	const { host } = await renderWorkSessions({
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
			{
				manifest,
				definitions: HOME_DEFINITIONS,
				web: homeWebEntry,
				main: {
					register(sdk: PluginSdk) {
						tasks = sdk.domainObjects.provide(Tasks, () => ({
							initialState: {
								signedIn: true,
								model: "Example/model-v2",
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
		update: (next: Partial<HomeState>) => tasks.setState({ ...tasks.state, ...next }),
		command: (id: string) => host.renderer.commands.execute(`kilo.home/${id}`),
	};
}
