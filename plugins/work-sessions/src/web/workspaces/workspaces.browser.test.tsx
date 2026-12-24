import { BookIcon } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
	definePlugin,
	KernelDialogs,
	KernelError,
	type DomainObjectProvider,
	type PluginEntry,
} from "@kilo-desktop/kernel";
import {
	KiloProjectMemory,
	KiloWorkStyle,
	type MemoryNote,
	type ProjectMemory,
} from "@kilo-desktop/plugin-core/contracts";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { renderShell, type GuestPlugin } from "@kilo-desktop/plugin-shell/testing";

import manifest from "../../../plugin.json";
import {
	Workspaces,
	WORK_SESSIONS_DEFINITIONS,
	WorkspaceSource,
	type CreateWorkspaceInput,
	type NewFolderDetails,
	type Workspace,
	type WorkspaceSourceProps,
	type GlobalOverrides,
	type InstructionFile,
	type MemorySettings,
	type PermissionDecision,
	type PermissionRules,
	type WorkspaceModels,
	ModelPicker,
	WorkspaceSettingsPage,
	type WorkspaceConfigSummary,
	WorkspaceConfig,
} from "../../contracts";
import { activateGlobalDefaults } from "../global-defaults";
import { activateWorkspaces } from "./index";

const workspacesWebEntry = definePlugin({
	register(sdk) {
		activateGlobalDefaults(sdk);
		return activateWorkspaces(sdk);
	},
});

/** Stands in for kilo.chat's model picker: a plain select of a few models. */
const modelPickerPlugin = {
	manifest: {
		manifestVersion: 1,
		id: "test.model-picker",
		displayName: "Model picker",
		version: "1.0.0",
		contributes: {
			extensions: {
				"kilo.work-sessions/model-picker": [{ id: "test" }],
				"kilo.work-sessions/workspace-settings-page": [
					{
						id: "tools",
						title: "Tools & Skills",
						group: "ai",
						fills: "tools",
						keywords: ["MCPs"],
					},
				],
			},
		},
	},
	web: definePlugin({
		register(sdk) {
			sdk.extensions.implement(WorkspaceSettingsPage, "tools", {
				icon: () => null,
				component: ({ workspace }) => <p>Tools for {workspace.name}</p>,
			});
			sdk.extensions.implement(ModelPicker, "test", (props) => (
				<span>
					<select
						aria-label={props["aria-label"]}
						disabled={props.disabled}
						value={props.value ?? ""}
						onChange={(event) => props.onChange(event.currentTarget.value)}
					>
						<option value="">Default</option>
						<option value="anthropic/opus">Opus</option>
						<option value="anthropic/sonnet">Sonnet</option>
					</select>
					{props.onEffortChange ? (
						<select
							aria-label={`${props["aria-label"]} effort`}
							disabled={props.disabled}
							value={props.effort ?? ""}
							onChange={(event) => props.onEffortChange?.(event.currentTarget.value)}
						>
							<option value="">Default</option>
							<option value="high">High</option>
						</select>
					) : null}
				</span>
			));
		},
	}),
};

const APP: Workspace = {
	id: "w-app",
	name: "App",
	color: "#5EA0F7",
	folders: [
		{ id: "f-app", path: "/projects/app", isPrimary: true, position: 0 },
		{ id: "f-docs", path: "/projects/docs", isPrimary: false, position: 1 },
	],
	createdAt: 1,
	updatedAt: 1,
};

const emptyOverrides: GlobalOverrides["overrides"] = {
	model: [],
	smallModel: [],
	effort: [],
	instructions: [],
	permissions: [],
	mcp: [],
	memoryModel: [],
	commitPrompt: [],
	defaultAgent: [],
};

/** Stands in for kilo.work-sessions' main workspaces area: workspaces kept in memory. */
function fakeWorkspacesMain(
	initial: Workspace[],
	options: {
		unavailable?: string[];
		newFolderLocation?: string | null;
		config?: WorkspaceConfigSummary;
		instructionFiles?: InstructionFile[];
		models?: WorkspaceModels;
		permissionRules?: PermissionRules;
		permissionLog?: PermissionDecision[];
		overrides?: Partial<GlobalOverrides["overrides"]>;
		memorySettings?: MemorySettings;
	} = {},
) {
	const calls = {
		create: vi.fn<(input: CreateWorkspaceInput) => void>(),
		update: vi.fn(),
		remove: vi.fn(),
		setActive: vi.fn(),
		addInstructionFiles: vi.fn(),
		removeInstructionFile: vi.fn(),
		setModels: vi.fn(),
		setModelsIn: vi.fn(),
		setMemorySettings: vi.fn(),
		addPermissionRule: vi.fn(),
		removePermissionRule: vi.fn(),
	};
	let failNext: string | undefined;
	const entry: PluginEntry = {
		register(sdk) {
			const set = (list: Workspace[], activeId: string | null) => {
				workspaces.setState({
					workspaces: list,
					activeId,
					unavailableFolderIds: options.unavailable ?? [],
				});
				sdk.context.set("hasWorkspaces", list.length > 0);
			};
			const fail = () => {
				if (!failNext) return;
				const message = failNext;
				failNext = undefined;
				throw new KernelError("VALIDATION", message);
			};
			const workspaces: DomainObjectProvider<typeof Workspaces> = sdk.domainObjects.provide(
				Workspaces,
				() => ({
					initialState: {
						workspaces: initial,
						activeId: null,
						unavailableFolderIds: options.unavailable ?? [],
					},
					methods: {
						create: (input) => {
							calls.create(input);
							fail();
							const created: Workspace = {
								id: `w-${workspaces.state.workspaces.length + 1}`,
								name: input.name || "new",
								...(input.color ? { color: input.color } : {}),
								folders: input.folders.map((folder, position) => ({
									...folder,
									id: `f-${position}`,
									position,
								})),
								createdAt: 1,
								updatedAt: 1,
							};
							set([...workspaces.state.workspaces, created], workspaces.state.activeId);
							return created;
						},
						update: async (input) => {
							await calls.update(input);
							fail();
							const updated = { ...APP, ...input, folders: APP.folders } as Workspace;
							set(
								workspaces.state.workspaces.map((w) => (w.id === input.id ? updated : w)),
								workspaces.state.activeId,
							);
							return updated;
						},
						remove: ({ id }) => {
							calls.remove(id);
							fail();
							set(
								workspaces.state.workspaces.filter((w) => w.id !== id),
								workspaces.state.activeId,
							);
							return { deleted: true };
						},
						setActive: ({ id }) => {
							calls.setActive(id);
							set(workspaces.state.workspaces, id);
						},
						authorize: () => ({ allowed: false }),
						checkFolders: () => {},
						newFolderLocation: () => ({ path: options.newFolderLocation ?? null }),
						newFolderPath: ({ parentPath, name }) => ({ path: `${parentPath}/${name}` }),
						rememberNewFolderLocation: () => {},
						revealInFileManager: () => ({ revealed: true }),
					},
				}),
			);
			set(initial, null);
			if (
				options.memorySettings ||
				options.overrides ||
				options.config ||
				options.instructionFiles ||
				options.models ||
				options.permissionRules ||
				options.permissionLog
			) {
				let rules: PermissionRules = options.permissionRules ?? { workspace: [], global: [] };
				let memory: MemorySettings = options.memorySettings ?? {
					own: { memoryModel: null, commitPrompt: null },
					inherited: { memoryModel: null, commitPrompt: null },
				};
				let log = options.permissionLog ?? [];
				let models: WorkspaceModels = options.models ?? {
					workspace: { model: null, smallModel: null, effort: null },
					global: { model: null, smallModel: null, effort: null },
					defaultAgent: "code",
				};
				const config = options.config ?? { file: null, overrides: [] };
				let files = options.instructionFiles ?? [];
				const listed = () => ({ files });
				sdk.domainObjects.provide(WorkspaceConfig, () => ({
					initialState: {},
					methods: {
						summary: () => config,
						mcpServers: () => ({ servers: [] }),
						setMcpEnabled: () => ({ servers: [] }),
						setAgentEnabled: () => undefined,
						agentDisabledIn: () => ({ workspaceIds: [] }),
						globalOverrides: () => ({
							overrides: {
								...emptyOverrides,
								...options.overrides,
							},
						}),
						defaultAgent: () => ({ own: null, inherited: null }),
						setDefaultAgent: () => ({ own: null, inherited: null }),
						disabledAgents: () => ({ names: [] }),
						memorySettings: () => memory,
						setMemorySettings: ({ workspaceId: _id, ...changes }) => {
							calls.setMemorySettings(changes);
							const next = { ...memory.own };
							for (const [key, value] of Object.entries(changes)) {
								if (value !== undefined) next[key as keyof typeof next] = value;
							}
							memory = { ...memory, own: next };
							return memory;
						},
						permissionRules: () => rules,
						addPermissionRule: ({ rule }) => {
							calls.addPermissionRule(rule);
							rules = { ...rules, workspace: [...rules.workspace, rule] };
							return rules;
						},
						removePermissionRule: ({ tool, pattern }) => {
							calls.removePermissionRule(tool, pattern);
							rules = {
								...rules,
								workspace: rules.workspace.filter(
									(rule) => rule.tool !== tool || rule.pattern !== pattern,
								),
							};
							return rules;
						},
						permissionLog: () => ({ entries: log }),
						clearPermissionLog: () => {
							log = [];
						},
						models: () => models,
						setModels: ({ workspaceId, ...changes }) => {
							calls.setModels(changes);
							calls.setModelsIn(workspaceId);
							const scope = workspaceId === null ? "global" : "workspace";
							const next = { ...models[scope] };
							for (const [key, value] of Object.entries(changes)) {
								if (value !== undefined) next[key as keyof typeof next] = value;
							}
							models = { ...models, [scope]: next };
							return models;
						},
						instructionFiles: listed,
						addInstructionFiles: ({ paths }) => {
							calls.addInstructionFiles(paths);
							const added = paths.map((file): InstructionFile => {
								const entry = file.replace("/projects/app/", "");
								return { entry, path: file, scope: "workspace", source: "config", exists: true };
							});
							files = [
								...files.filter((file) => file.scope === "workspace"),
								...added,
								...files.filter((file) => file.scope === "global"),
							];
							return listed();
						},
						removeInstructionFile: ({ entry }) => {
							calls.removeInstructionFile(entry);
							files = files.filter((file) => file.entry !== entry);
							return listed();
						},
					},
				}));
			}
		},
	};
	return { entry, calls, failNextWith: (message: string) => (failNext = message) };
}

async function renderApp(
	options: {
		workspaces?: Workspace[];
		unavailable?: string[];
		desktop?: boolean;
		pickedFolders?: string[];
		onboarding?: boolean;
		localStorage?: Record<string, string>;
		newFolderLocation?: string | null;
		guests?: GuestPlugin[];
		config?: WorkspaceConfigSummary;
		instructionFiles?: InstructionFile[];
		pickedFiles?: string[];
		models?: WorkspaceModels;
		permissionRules?: PermissionRules;
		permissionLog?: PermissionDecision[];
		overrides?: Partial<GlobalOverrides["overrides"]>;
		memorySettings?: MemorySettings;
		memory?: ProjectMemory;
	} = {},
) {
	const memoryCalls = { setEnabled: vi.fn(), remember: vi.fn(), forget: vi.fn() };
	const fake = fakeWorkspacesMain(options.workspaces ?? [], {
		...(options.unavailable ? { unavailable: options.unavailable } : {}),
		...(options.newFolderLocation === undefined
			? {}
			: { newFolderLocation: options.newFolderLocation }),
		...(options.config ? { config: options.config } : {}),
		...(options.instructionFiles ? { instructionFiles: options.instructionFiles } : {}),
		...(options.models ? { models: options.models } : {}),
		...(options.permissionRules ? { permissionRules: options.permissionRules } : {}),
		...(options.permissionLog ? { permissionLog: options.permissionLog } : {}),
		...(options.overrides ? { overrides: options.overrides } : {}),
		...(options.memorySettings ? { memorySettings: options.memorySettings } : {}),
	});
	const open = vi.fn((input: { directory?: boolean }) => ({
		paths: (input.directory === false ? options.pickedFiles : options.pickedFolders) ?? [],
	}));
	const host = await renderShell(
		[
			{
				manifest,
				definitions: WORK_SESSIONS_DEFINITIONS,
				main: fake.entry,
				web: workspacesWebEntry,
			},
			...(options.guests ?? []),
			modelPickerPlugin,
		],
		{
			desktop: options.desktop ?? true,
			core: (sdk) => {
				sdk.context.set("termsAccepted", true);
				sdk.domainObjects.provide(KiloWorkStyle, () => ({
					initialState: { style: null },
					methods: { conflicts: () => ({ keys: [] }), apply: () => undefined },
				}));
				let memory: ProjectMemory = options.memory ?? {
					enabled: false,
					folder: "/data/memory/app",
					notes: [],
				};
				const note = (text: string, group: MemoryNote["group"]): MemoryNote => ({
					id: `${group}.md:Facts:${text}`,
					key: text.toLowerCase().replace(/\W+/g, "_"),
					group,
					section: "Facts",
					text,
					updatedAt: Date.now(),
				});
				sdk.domainObjects.provide(KiloProjectMemory, () => ({
					initialState: {},
					methods: {
						read: () => memory,
						setEnabled: ({ enabled }) => {
							memoryCalls.setEnabled(enabled);
							memory = { ...memory, enabled };
							return memory;
						},
						remember: ({ text, group, replaces }) => {
							memoryCalls.remember({ text, group, replaces });
							const kept = memory.notes.filter((entry) => entry.key !== replaces);
							memory = { ...memory, notes: [...kept, note(text, group)] };
							return memory;
						},
						forget: ({ key }) => {
							memoryCalls.forget(key);
							memory = { ...memory, notes: memory.notes.filter((entry) => entry.key !== key) };
							return memory;
						},
					},
				}));
			},
			onboarding: options.onboarding ?? false,
			...(options.localStorage ? { localAppearance: options.localStorage } : {}),
			pathForFile: (file) => `/dropped/${file.name}`,
			beforeRender: (main) => {
				main.kernelSdk.domainObjects.provide(KernelDialogs, () => ({
					initialState: {},
					methods: { open, save: () => ({ path: null }) } as never,
				}));
			},
		},
	);
	const run = (command: "add-workspace" | "manage-workspaces") =>
		host.renderer.commands.execute(`kilo.work-sessions/${command}`);
	return { ...fake, open, host, run, memoryCalls };
}

const createDialog = () => page.getByTestId("workspace-create-dialog");
const manager = () => page.getByTestId("workspace-manager-dialog");
const settings = () => page.getByTestId("workspace-settings-dialog");

/** Opens New workspace on its Local folder source. */
async function addFromLocalFolder(run: (command: "add-workspace") => Promise<unknown>) {
	await run("add-workspace");
	await createDialog()
		.getByRole("button", { name: /Local folder/ })
		.click();
}

describe("Manage workspaces", () => {
	it("explains there are none yet, and creates one from the footer", async () => {
		const { run } = await renderApp();

		await run("manage-workspaces");

		await expect.element(manager().getByText("No workspaces yet")).toBeVisible();
		await manager().getByRole("button", { name: "Create workspace" }).click();
		await expect
			.element(createDialog().getByRole("heading", { name: "New workspace", exact: true }))
			.toBeVisible();
	});

	it("opens settings for and deletes listed workspaces", async () => {
		const { run, calls } = await renderApp({ workspaces: [APP] });
		await run("manage-workspaces");

		await manager().getByRole("button", { name: "Workspace settings for App" }).click();
		await expect.element(settings().getByRole("heading", { name: "Overview" })).toBeVisible();
		await userEvent.keyboard("{Escape}");

		await run("manage-workspaces");
		await manager().getByRole("button", { name: "Delete App" }).click();
		await page.getByRole("button", { name: "Delete workspace" }).click();
		await vi.waitFor(() => expect(calls.remove).toHaveBeenCalledWith("w-app"));
	});

	it("keeps the delete confirmation open with the reason when deleting fails", async () => {
		const { run, failNextWith } = await renderApp({ workspaces: [APP] });
		await run("manage-workspaces");
		await manager().getByRole("button", { name: "Delete App" }).click();
		failNextWith("Workspace is in use.");

		await page.getByRole("button", { name: "Delete workspace" }).click();

		await expect.element(page.getByText("Workspace is in use.")).toBeVisible();
	});

	it("opens settings or delete for a given workspace, as other plugins do", async () => {
		const { host, calls } = await renderApp({ workspaces: [APP] });

		await host.renderer.commands.execute("kilo.work-sessions/edit-workspace", {
			workspaceId: "w-app",
		});
		await expect.element(settings().getByRole("heading", { name: "Overview" })).toBeVisible();
		await userEvent.keyboard("{Escape}");

		await host.renderer.commands.execute("kilo.work-sessions/delete-workspace", {
			workspaceId: "w-app",
		});
		await page.getByRole("button", { name: "Delete workspace" }).click();
		await vi.waitFor(() => expect(calls.remove).toHaveBeenCalledWith("w-app"));
	});
});

describe("Workspace settings", () => {
	const DOCS: Workspace = {
		id: "w-docs",
		name: "Docs",
		color: "#34D399",
		folders: [{ id: "f-site", path: "/projects/site", isPrimary: true, position: 0 }],
		createdAt: 1,
		updatedAt: 1,
	};
	const APP_FOLDERS = [
		{ path: "/projects/app", isPrimary: true },
		{ path: "/projects/docs", isPrimary: false },
	];

	async function openSettings(options: Parameters<typeof renderApp>[0] = {}) {
		// A desktop window: the default phone-sized viewport squeezes the page column to nothing.
		await page.viewport(1280, 900);
		const app = await renderApp({ workspaces: [APP], ...options });
		await app.host.renderer.commands.execute("kilo.work-sessions/edit-workspace", {
			workspaceId: "w-app",
		});
		await expect.element(settings().getByRole("heading", { name: "Overview" })).toBeVisible();
		return app;
	}

	it("renames the workspace when the name field is left", async () => {
		const { calls } = await openSettings();
		const name = settings().getByRole("textbox", { name: "Name" });
		await expect.element(name).toHaveValue("App");

		await name.fill("Renamed");
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() =>
			expect(calls.update).toHaveBeenCalledWith({
				id: "w-app",
				name: "Renamed",
				color: "#5EA0F7",
				folders: APP_FOLDERS,
			}),
		);
	});

	it("keeps a pending rename when the same click picks a colour", async () => {
		const { calls } = await openSettings();
		let finishRename!: () => void;
		calls.update.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finishRename = resolve;
			}),
		);
		await settings().getByRole("textbox", { name: "Name" }).fill("Renamed");
		await settings().getByRole("button", { name: "Green", exact: true }).click();
		finishRename();
		await vi.waitFor(() => expect(calls.update).toHaveBeenCalledTimes(2));
		expect(calls.update).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: "Renamed", color: "#34D399" }),
		);
	});

	it("saves a new identity colour as soon as it is picked", async () => {
		const { calls } = await openSettings();

		await settings().getByRole("button", { name: "Green", exact: true }).click();

		await vi.waitFor(() =>
			expect(calls.update).toHaveBeenCalledWith(expect.objectContaining({ color: "#34D399" })),
		);
	});

	it("keeps a workspace's custom colour", async () => {
		await openSettings({ workspaces: [{ ...APP, color: "#123456" }] });

		await expect
			.element(settings().getByRole("button", { name: "Custom color #123456" }))
			.toHaveAttribute("aria-pressed", "true");
	});

	it("saves folder changes as they are made", async () => {
		const { calls } = await openSettings({ pickedFolders: ["/projects/api"] });

		await settings().getByRole("button", { name: "Make primary" }).click();
		await vi.waitFor(() =>
			expect(calls.update).toHaveBeenLastCalledWith(
				expect.objectContaining({
					folders: [
						{ path: "/projects/docs", isPrimary: true },
						{ path: "/projects/app", isPrimary: false },
					],
				}),
			),
		);

		await settings().getByRole("button", { name: "Remove /projects/docs" }).click();
		await vi.waitFor(() =>
			expect(calls.update).toHaveBeenLastCalledWith(
				expect.objectContaining({ folders: [{ path: "/projects/app", isPrimary: true }] }),
			),
		);

		await settings().getByRole("button", { name: "Add folder" }).click();
		await vi.waitFor(() =>
			expect(calls.update).toHaveBeenLastCalledWith(
				expect.objectContaining({
					folders: [...APP_FOLDERS, { path: "/projects/api", isPrimary: false }],
				}),
			),
		);
	});

	it("keeps the last folder", async () => {
		await openSettings({ workspaces: [{ ...APP, folders: [APP.folders[0]!] }] });

		await expect
			.element(settings().getByRole("button", { name: "Remove /projects/app" }))
			.toBeDisabled();
	});

	it("marks folders that can't be read", async () => {
		await openSettings({ unavailable: ["f-docs"] });

		const unavailable = settings().getByTestId("workspace-folder-unavailable");
		await expect.element(unavailable).toBeVisible();
		await expect.element(unavailable).toHaveTextContent("This folder is unavailable.");
	});

	it("explains a change that can't be saved", async () => {
		const { failNextWith } = await openSettings();
		failNextWith("Workspace folders must be unique.");

		await settings().getByRole("button", { name: "Green", exact: true }).click();

		await expect.element(settings().getByText("Workspace folders must be unique.")).toBeVisible();
	});

	it("switches to another workspace from the picker", async () => {
		await openSettings({ workspaces: [APP, DOCS] });

		await settings().getByTestId("workspace-settings-picker").click();
		await page.getByRole("menuitemradio", { name: "Docs" }).click();

		await expect.element(settings().getByRole("textbox", { name: "Name" })).toHaveValue("Docs");
	});

	it("keeps the page but not a draft permission rule when switching workspaces", async () => {
		await openSettings({ workspaces: [APP, DOCS] });
		await settings().getByRole("button", { name: "Permissions" }).click();
		await settings().getByRole("button", { name: "Add rule" }).click();
		const pattern = settings().getByRole("textbox", { name: "Pattern" });
		await pattern.fill("git status*");
		await settings().getByTestId("workspace-settings-picker").click();
		await page.getByRole("menuitemradio", { name: "Docs" }).click();

		await expect.element(settings().getByRole("heading", { name: "Permissions" })).toBeVisible();
		await expect.element(pattern).not.toBeInTheDocument();
	});

	it("shows pages that aren't ready yet as coming soon", async () => {
		await openSettings();

		await settings().getByRole("button", { name: "Agents" }).click();

		await expect.element(settings().getByRole("heading", { name: "Agents" })).toBeVisible();
		await expect.element(settings().getByText("Coming soon")).toBeVisible();
	});

	it("shows the workspace's kilo.json and the settings it overrides", async () => {
		await openSettings({
			config: {
				file: { path: "/projects/app/kilo.json", displayPath: "app/kilo.json", tracked: true },
				overrides: [
					{ setting: "Default model", page: "models", value: "anthropic/claude-opus-4-6" },
					{ setting: "Permission rules", page: "permissions", value: "2 rules" },
				],
			},
		});

		const file = settings().getByTestId("workspace-config-file");
		await expect.element(file.getByText("app/kilo.json")).toBeVisible();
		await expect.element(file.getByText(/Tracked by git/)).toBeVisible();

		await settings().getByRole("button", { name: "Permission rules: 2 rules" }).click();
		await expect.element(settings().getByRole("heading", { name: "Permissions" })).toBeVisible();
	});

	it("says when a workspace has no kilo.json of its own", async () => {
		await openSettings({ config: { file: null, overrides: [] } });

		await expect.element(settings().getByText("No kilo.json")).toBeVisible();
		await expect
			.element(settings().getByText("No overrides. This workspace uses Global AI settings."))
			.toBeVisible();
	});

	describe("Memory & Instructions", () => {
		const file = (
			entry: string,
			scope: InstructionFile["scope"],
			source: InstructionFile["source"],
			exists: boolean | null = true,
		): InstructionFile => ({
			entry,
			path: entry.startsWith("/") ? entry : `/projects/app/${entry}`,
			scope,
			source,
			exists,
		});

		async function openPage(options: Parameters<typeof renderApp>[0] = {}) {
			const app = await openSettings(options);
			await settings().getByRole("button", { name: "Memory & Instructions" }).click();
			await expect
				.element(settings().getByRole("heading", { name: "Memory & Instructions" }))
				.toBeVisible();
			return app;
		}

		it("lists the workspace's instruction files before the global ones", async () => {
			await openPage({
				instructionFiles: [
					file("AGENTS.md", "workspace", "discovered"),
					file("docs/style.md", "workspace", "config", false),
					file("/home/me/.config/kilo/AGENTS.md", "global", "discovered"),
				],
			});

			const rows = settings().getByTestId("instruction-file");
			await expect.element(rows.nth(0).getByText("AGENTS.md", { exact: true })).toBeVisible();
			await expect.element(rows.nth(0).getByText("Workspace")).toBeVisible();
			await expect.element(rows.nth(1).getByText("docs/style.md")).toBeVisible();
			await expect.element(rows.nth(1).getByText("Missing")).toBeVisible();
			await expect.element(rows.nth(2).getByText("/home/me/.config/kilo/AGENTS.md")).toBeVisible();
			await expect.element(rows.nth(2).getByText("Global")).toBeVisible();
			await expect
				.element(settings().getByRole("button", { name: "Remove AGENTS.md" }))
				.not.toBeInTheDocument();
		});

		it("adds instruction files from the file picker and removes listed ones", async () => {
			const { calls } = await openPage({
				instructionFiles: [file("docs/style.md", "workspace", "config")],
				pickedFiles: ["/projects/app/CONTRIBUTING.md"],
			});

			await settings().getByRole("button", { name: "Add file" }).click();
			await expect.element(settings().getByText("CONTRIBUTING.md")).toBeVisible();
			expect(calls.addInstructionFiles).toHaveBeenCalledWith(["/projects/app/CONTRIBUTING.md"]);

			await settings().getByRole("button", { name: "Remove docs/style.md" }).click();
			await expect.element(settings().getByText("docs/style.md")).not.toBeInTheDocument();
			expect(calls.removeInstructionFile).toHaveBeenCalledWith("docs/style.md");
		});

		it("shows save errors inside the memory editor and keeps the note for retry", async () => {
			const { memoryCalls } = await openPage();
			memoryCalls.remember.mockImplementationOnce(() => {
				throw new KernelError("VALIDATION", "Memory is read-only.");
			});
			await settings().getByRole("button", { name: "New memory" }).click();
			const editor = page.getByTestId("memory-note-dialog");
			const note = editor.getByRole("textbox", { name: "Memory" });
			await note.fill("Use pnpm");
			await editor.getByRole("button", { name: "Save" }).click();
			await expect.element(editor.getByText("Memory is read-only.")).toBeVisible();
			await expect.element(note).toHaveValue("Use pnpm");
			await editor.getByRole("button", { name: "Save" }).click();
			await expect.element(settings().getByText("Use pnpm")).toBeVisible();
		});

		it("turns memory on, then adds, edits and forgets notes", async () => {
			const { memoryCalls } = await openPage({ instructionFiles: [] });
			const memory = settings().getByTestId("workspace-memory");
			await expect.element(memory.getByText(/Memory is off in this workspace/)).toBeVisible();
			await expect.element(memory.getByText(/outside the repo/)).toBeVisible();

			await memory.getByRole("switch", { name: "Use memory" }).click();
			await vi.waitFor(() => expect(memoryCalls.setEnabled).toHaveBeenCalledWith(true));
			await expect.element(memory.getByRole("switch", { name: "Use memory" })).toBeChecked();

			await memory.getByRole("button", { name: "New memory" }).click();
			await page.getByRole("textbox", { name: "Memory" }).fill("Use pnpm, never npm");
			await page.getByRole("button", { name: "Save" }).click();
			await expect.element(memory.getByText("Use pnpm, never npm")).toBeVisible();

			await memory.getByRole("button", { name: "Memory note actions" }).click();
			await page.getByRole("menuitem", { name: "Edit" }).click();
			await page.getByRole("textbox", { name: "Memory" }).fill("Use pnpm 10, never npm");
			await page.getByRole("button", { name: "Save" }).click();
			await expect.element(memory.getByText("Use pnpm 10, never npm")).toBeVisible();
			expect(memoryCalls.remember).toHaveBeenLastCalledWith({
				text: "Use pnpm 10, never npm",
				group: "project",
				replaces: "use_pnpm_never_npm",
			});

			await memory.getByRole("button", { name: "Memory note actions" }).click();
			await page.getByRole("menuitem", { name: "Forget" }).click();
			await expect.element(memory.getByText("Use pnpm 10, never npm")).not.toBeInTheDocument();
		});

		it("inherits the global memory model and overrides the commit prompt", async () => {
			const { calls } = await openPage({
				instructionFiles: [],
				memorySettings: {
					own: { memoryModel: null, commitPrompt: null },
					inherited: { memoryModel: "anthropic/sonnet", commitPrompt: null },
				},
			});
			const model = settings().getByRole("group", { name: "Memory model" });
			await expect.element(model.getByText("Global: anthropic/sonnet")).toBeVisible();
			await expect
				.element(model.getByRole("button", { name: "Open Global Memory & Instructions" }))
				.toBeVisible();

			await settings()
				.getByRole("textbox", { name: "Commit message prompt" })
				.fill("Use Conventional Commits.");
			await userEvent.keyboard("{Tab}");

			await vi.waitFor(() =>
				expect(calls.setMemorySettings).toHaveBeenCalledWith({
					commitPrompt: "Use Conventional Commits.",
				}),
			);
			const prompt = settings().getByRole("group", { name: "Commit message prompt" });
			await expect.element(prompt.getByText("Workspace only")).toBeVisible();
			await expect
				.element(prompt.getByRole("button", { name: "Reset Commit message prompt" }))
				.toBeVisible();
		});

		it("turns memory on when a note is added while it's off", async () => {
			const { memoryCalls } = await openPage({ instructionFiles: [] });

			await settings().getByRole("button", { name: "New memory" }).click();
			await page.getByRole("textbox", { name: "Memory" }).fill("Use pnpm");
			await page.getByRole("button", { name: "Save" }).click();

			await expect.element(settings().getByText("Use pnpm", { exact: true })).toBeVisible();
			expect(memoryCalls.setEnabled).toHaveBeenCalledWith(true);
		});

		it("explains how to start when there are no instruction files", async () => {
			await openPage({ instructionFiles: [] });

			await expect.element(settings().getByText(/No instruction files yet/)).toBeVisible();
		});
	});

	describe("Models", () => {
		const GLOBAL = { model: "anthropic/sonnet", smallModel: null, effort: null };

		async function openModels(models: WorkspaceModels) {
			const app = await openSettings({ models });
			await settings().getByRole("button", { name: "Models", exact: true }).click();
			await expect.element(settings().getByRole("heading", { name: "Models" })).toBeVisible();
			return app;
		}

		it("shows inherited models locked until overridden, then saves the pick", async () => {
			const { calls } = await openModels({
				workspace: { model: null, smallModel: null, effort: null },
				global: GLOBAL,
				defaultAgent: "code",
			});
			const row = settings().getByRole("group", { name: "Default model" });
			await expect.element(row.getByText("Global: anthropic/sonnet")).toBeVisible();
			await expect
				.element(row.getByRole("combobox", { name: "Default model", exact: true }))
				.toBeDisabled();

			await row.getByRole("button", { name: "Override Default model" }).click();
			await row
				.getByRole("combobox", { name: "Default model", exact: true })
				.selectOptions("anthropic/opus");

			await vi.waitFor(() =>
				expect(calls.setModels).toHaveBeenCalledWith({ model: "anthropic/opus" }),
			);
			await expect.element(row.getByText("Overridden")).toBeVisible();
		});

		it("saves the default agent's effort and resets an override", async () => {
			const { calls } = await openModels({
				workspace: { model: "anthropic/opus", smallModel: null, effort: null },
				global: GLOBAL,
				defaultAgent: "code",
			});
			const row = settings().getByRole("group", { name: "Default model" });

			await row.getByRole("combobox", { name: "Default model effort" }).selectOptions("high");
			await vi.waitFor(() => expect(calls.setModels).toHaveBeenCalledWith({ effort: "high" }));

			await row.getByRole("button", { name: "Reset" }).click();
			await vi.waitFor(() =>
				expect(calls.setModels).toHaveBeenLastCalledWith({ model: null, effort: null }),
			);
		});

		it("lets a model be picked straight away when there is none to inherit", async () => {
			const { calls } = await openModels({
				workspace: { model: null, smallModel: null, effort: null },
				global: GLOBAL,
				defaultAgent: "code",
			});
			const small = settings().getByRole("group", { name: "Small model" });

			await expect
				.element(small.getByRole("button", { name: "Override Small model" }))
				.not.toBeInTheDocument();
			await small
				.getByRole("combobox", { name: "Small model", exact: true })
				.selectOptions("anthropic/opus");

			await vi.waitFor(() =>
				expect(calls.setModels).toHaveBeenCalledWith({ smallModel: "anthropic/opus" }),
			);
			await expect.element(small.getByRole("button", { name: "Reset" })).toBeVisible();
		});

		it("marks a model set only in the workspace, and shows upcoming fields", async () => {
			await openModels({
				workspace: { model: null, smallModel: "anthropic/opus", effort: null },
				global: GLOBAL,
				defaultAgent: "code",
			});
			const small = settings().getByRole("group", { name: "Small model" });

			await expect.element(small.getByText("Workspace only")).toBeVisible();
			await expect
				.element(small.getByRole("combobox", { name: "Small model effort" }))
				.not.toBeInTheDocument();
			await expect.element(settings().getByText("Subagent model")).toBeVisible();
			await expect.element(settings().getByText("Coming soon").first()).toBeVisible();
		});
	});

	describe("Permissions", () => {
		const decision = (patch: Partial<PermissionDecision>): PermissionDecision => ({
			id: "d1",
			at: Date.now(),
			chatId: "ses_1",
			tool: "bash",
			patterns: ["pnpm test"],
			decision: "allowed-once",
			by: "you",
			...patch,
		});

		async function openPermissions(options: Parameters<typeof renderApp>[0]) {
			const app = await openSettings(options);
			await settings().getByRole("button", { name: "Permissions", exact: true }).click();
			await expect.element(settings().getByRole("heading", { name: "Permissions" })).toBeVisible();
			return app;
		}

		it("lists workspace rules before App rules, and removes only workspace ones", async () => {
			const { calls } = await openPermissions({
				permissionRules: {
					workspace: [{ tool: "bash", pattern: "pnpm test*", action: "allow" }],
					global: [{ tool: "edit", pattern: "*", action: "ask" }],
				},
			});
			const rows = settings().getByTestId("workspace-permission-rule");

			await expect.element(rows.nth(0).getByText("This workspace")).toBeVisible();
			await expect.element(rows.nth(1).getByText("Global")).toBeVisible();
			await expect
				.element(settings().getByRole("button", { name: "Remove edit *" }))
				.not.toBeInTheDocument();

			await settings().getByRole("button", { name: "Remove bash pnpm test*" }).click();
			await vi.waitFor(() =>
				expect(calls.removePermissionRule).toHaveBeenCalledWith("bash", "pnpm test*"),
			);
			await expect.element(settings().getByText("pnpm test*")).not.toBeInTheDocument();
		});

		it("collapses a long list of App rules", async () => {
			const global = Array.from({ length: 8 }, (_, index) => ({
				tool: "bash",
				pattern: `cmd${index} *`,
				action: "allow" as const,
			}));
			await openPermissions({ permissionRules: { workspace: [], global } });

			await expect.element(settings().getByText("cmd6 *")).not.toBeInTheDocument();
			await settings().getByRole("button", { name: "Show all 8 Global rules" }).click();
			await expect.element(settings().getByText("cmd6 *")).toBeVisible();
		});

		it("adds a workspace rule", async () => {
			const { calls } = await openPermissions({ permissionRules: { workspace: [], global: [] } });

			await settings().getByRole("button", { name: "Add rule" }).click();
			await settings().getByRole("textbox", { name: "Pattern" }).fill("git status*");
			await settings().getByRole("button", { name: "Add", exact: true }).click();

			await vi.waitFor(() =>
				expect(calls.addPermissionRule).toHaveBeenCalledWith({
					tool: "bash",
					pattern: "git status*",
					action: "allow",
				}),
			);
			await expect.element(settings().getByText("git status*")).toBeVisible();
		});

		it("logs decisions and turns one into a workspace rule", async () => {
			const { calls } = await openPermissions({
				permissionLog: [
					decision({ id: "d2", decision: "blocked", tool: "edit", patterns: ["ci.yml"] }),
					decision({ id: "d1", by: "auto" }),
				],
			});
			const entries = settings().getByTestId("workspace-permission-decision");

			await expect.element(entries.nth(0).getByText("Blocked")).toBeVisible();
			await expect.element(entries.nth(0).getByText("You")).toBeVisible();
			await expect.element(entries.nth(1).getByText("Allowed once")).toBeVisible();
			await expect.element(entries.nth(1).getByText("Auto-approved")).toBeVisible();

			await entries
				.nth(0)
				.getByRole("button", { name: /Make a rule/ })
				.click();
			await page.getByRole("menuitem", { name: "Always deny in this workspace" }).click();
			await vi.waitFor(() =>
				expect(calls.addPermissionRule).toHaveBeenCalledWith({
					tool: "edit",
					pattern: "ci.yml",
					action: "deny",
				}),
			);

			await settings().getByRole("button", { name: "Clear log" }).click();
			await expect.element(settings().getByText(/No decisions yet/)).toBeVisible();
		});
	});

	it("opens a direct link to the plugin filling Tools", async () => {
		const { host } = await renderApp({ workspaces: [APP] });
		await host.renderer.commands.execute("kilo.work-sessions/edit-workspace", {
			workspaceId: APP.id,
			page: "tools",
		});
		await expect.element(settings().getByText("Tools for App")).toBeVisible();
	});

	it("shows another plugin's page in place of the Tools placeholder", async () => {
		await openSettings();

		await settings().getByRole("button", { name: "Tools & Skills", exact: true }).click();

		await expect.element(settings().getByText("Tools for App")).toBeVisible();
		await expect.element(settings().getByText("Coming soon")).not.toBeInTheDocument();
	});

	it("keeps Overview above the five AI pages in global settings order", async () => {
		await openSettings();
		const nav = settings().getByRole("navigation", { name: "Workspace settings" });
		expect(
			nav
				.getByRole("button")
				.elements()
				.map((button) => button.textContent),
		).toEqual([
			"App",
			"Overview",
			"Agents",
			"Memory & Instructions",
			"Models",
			"Permissions",
			"Tools & Skills",
		]);
		await expect.element(nav.getByText("AI", { exact: true })).toBeVisible();
	});

	it("has no Environment page", async () => {
		await openSettings();

		await expect
			.element(settings().getByRole("button", { name: "Environment" }))
			.not.toBeInTheDocument();
	});

	it("can clear an empty search with Escape and open a matching page with Enter", async () => {
		await openSettings();
		const search = settings().getByRole("searchbox", { name: "Search workspace settings" });
		await search.fill("absent");
		await expect.element(settings().getByText("No matching pages")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect.element(search).toHaveValue("");
		await search.fill("perm");
		await userEvent.keyboard("{Enter}");
		await expect.element(settings().getByRole("heading", { name: "Permissions" })).toBeVisible();
		await expect.element(settings().getByRole("button", { name: "Overview" })).toBeVisible();
	});

	it("filters pages by search", async () => {
		await openSettings();

		const search = settings().getByRole("searchbox", { name: "Search workspace settings" });
		await search.fill("agen");

		await expect.element(settings().getByRole("button", { name: "Agents" })).toBeVisible();
		await expect
			.element(settings().getByRole("button", { name: "Models" }))
			.not.toBeInTheDocument();
		for (const term of ["MCP", "Tools and Skills", "Tools & Skills"]) {
			await search.fill(term);
			await expect
				.element(settings().getByRole("button", { name: "Tools & Skills" }))
				.toBeVisible();
		}
	});
});

describe("Add workspace", () => {
	it("picks folders, chooses the primary and a colour, then creates and activates it", async () => {
		const { run, calls, open } = await renderApp({
			pickedFolders: ["/projects/app", "/projects/docs"],
		});

		await addFromLocalFolder(run);
		await createDialog().getByTestId("workspace-folder-dropzone").click();
		await vi.waitFor(() =>
			expect(open).toHaveBeenCalledWith({ directory: true, multiple: true }, expect.anything()),
		);
		await createDialog().getByRole("button", { name: "Make primary" }).click();
		await createDialog().getByRole("button", { name: "Green", exact: true }).click();
		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await vi.waitFor(() =>
			expect(calls.create).toHaveBeenCalledWith(
				expect.objectContaining({
					color: "#34D399",
					folders: [
						{ path: "/projects/docs", isPrimary: true },
						{ path: "/projects/app", isPrimary: false },
					],
					source: "dialog",
				}),
			),
		);
		await vi.waitFor(() => expect(calls.setActive).toHaveBeenCalledWith("w-1"));
		await expect.element(createDialog()).not.toBeInTheDocument();
	});

	it("makes the next folder primary when the primary is removed", async () => {
		const { run, calls } = await renderApp({ pickedFolders: ["/projects/app", "/projects/docs"] });
		await addFromLocalFolder(run);
		await createDialog().getByTestId("workspace-folder-dropzone").click();
		await expect.element(createDialog().getByText("docs", { exact: true })).toBeVisible();

		await createDialog().getByRole("button", { name: "Remove /projects/app" }).click();
		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await vi.waitFor(() =>
			expect(calls.create).toHaveBeenCalledWith(
				expect.objectContaining({ folders: [{ path: "/projects/docs", isPrimary: true }] }),
			),
		);
	});

	it("needs at least one folder", async () => {
		const { run } = await renderApp();
		await addFromLocalFolder(run);

		await expect
			.element(createDialog().getByRole("button", { name: "Create workspace" }))
			.toBeDisabled();
	});

	it("accepts dropped folders and refuses anything else", async () => {
		const { run } = await renderApp();
		await addFromLocalFolder(run);
		await expect.element(createDialog().getByTestId("workspace-folder-dropzone")).toBeVisible();
		const dropZone = createDialog().getByTestId("workspace-folder-dropzone").element();
		const dataTransfer = {
			items: [
				{
					webkitGetAsEntry: () => ({ isDirectory: true }),
					getAsFile: () => new File([], "ProjectDir"),
				},
				{
					webkitGetAsEntry: () => ({ isDirectory: false }),
					getAsFile: () => new File([], "notes.txt"),
				},
			],
		};
		for (const type of ["dragover", "drop"]) {
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
			dropZone.dispatchEvent(event);
		}

		await expect.element(page.getByText("ProjectDir", { exact: true })).toBeVisible();
		await expect.element(page.getByText("Only folders can be added to a workspace.")).toBeVisible();
	});

	it("explains a workspace that can't be saved", async () => {
		const { run, failNextWith } = await renderApp({ pickedFolders: ["/projects/app"] });
		await addFromLocalFolder(run);
		await createDialog().getByTestId("workspace-folder-dropzone").click();
		await expect.element(createDialog().getByText("app", { exact: true })).toBeVisible();
		failNextWith("Workspace folders must be unique.");

		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await expect.element(page.getByText("Workspace folders must be unique.")).toBeVisible();
	});

	it("says folders can only be chosen in the desktop app", async () => {
		const { run } = await renderApp({ desktop: false });
		await addFromLocalFolder(run);

		await expect
			.element(createDialog().getByText("Folder selection requires the desktop app."))
			.toBeVisible();
	});
});

describe("New workspace in a new folder", () => {
	it("makes an empty folder named after the workspace at the remembered location", async () => {
		const { run, calls } = await renderApp({ newFolderLocation: "/projects" });
		await addFromLocalFolder(run);

		await createDialog().getByRole("button", { name: "New folder" }).click();
		await createDialog().getByTestId("workspace-name").fill("Fresh Idea");
		await expect
			.element(createDialog().getByTestId("workspace-location-preview"))
			.toHaveAttribute("title", "/projects/Fresh Idea");
		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await vi.waitFor(() =>
			expect(calls.create).toHaveBeenCalledWith(
				expect.objectContaining({
					name: "Fresh Idea",
					folders: [{ path: "/projects/Fresh Idea", isPrimary: true }],
					createFolders: ["/projects/Fresh Idea"],
					source: "dialog-new-folder",
				}),
			),
		);
		await vi.waitFor(() => expect(calls.setActive).toHaveBeenCalledWith("w-1"));
		await expect.element(createDialog()).not.toBeInTheDocument();
	});

	it("puts the new folder where the person chooses", async () => {
		const { run, calls, open } = await renderApp({
			newFolderLocation: "/projects",
			pickedFolders: ["/elsewhere"],
		});
		await addFromLocalFolder(run);
		await createDialog().getByRole("button", { name: "New folder" }).click();
		await createDialog().getByTestId("workspace-name").fill("Notes");

		await createDialog().getByRole("button", { name: "Change location" }).click();
		await vi.waitFor(() =>
			expect(open).toHaveBeenCalledWith(
				{ directory: true, multiple: false, defaultPath: "/projects" },
				expect.anything(),
			),
		);
		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await vi.waitFor(() =>
			expect(calls.create).toHaveBeenCalledWith(
				expect.objectContaining({ createFolders: ["/elsewhere/Notes"] }),
			),
		);
	});

	it("needs a name and a location", async () => {
		const { run } = await renderApp({ newFolderLocation: null });
		await addFromLocalFolder(run);
		await createDialog().getByRole("button", { name: "New folder" }).click();
		await createDialog().getByTestId("workspace-name").fill("Notes");

		await expect.element(createDialog().getByText("No location chosen")).toBeVisible();
		await expect
			.element(createDialog().getByRole("button", { name: "Create workspace" }))
			.toBeDisabled();
	});
});

/** acme.templates: a workspace source that makes its folder with kilo.work-sessions' form. */
function templateSource(
	create: (details: NewFolderDetails) => Promise<Workspace>,
	prepare?: () => void,
): GuestPlugin {
	function TemplateSource({ NewFolderForm }: WorkspaceSourceProps) {
		return (
			<NewFolderForm
				description="Name it and choose where it goes."
				suggestedName="starter"
				pendingLabel="Copying…"
				errorTitle="Couldn't copy the template"
				create={create}
			/>
		);
	}
	return {
		manifest: {
			manifestVersion: 1,
			id: "acme.templates",
			displayName: "Acme templates",
			version: "1.0.0",
			requires: { "kilo.work-sessions/workspace-source": "optional" },
			contributes: {
				extensions: {
					"kilo.work-sessions/workspace-source": [
						{
							id: "template",
							title: "Template",
							description: "Start from a template.",
							priority: 10,
						},
					],
				},
			},
		},
		web: definePlugin({
			register(sdk) {
				sdk.extensions.implement(WorkspaceSource, "template", {
					icon: BookIcon,
					Component: TemplateSource,
					...(prepare ? { prepare } : {}),
				});
			},
		}),
	};
}

describe("workspace sources", () => {
	it("lists contributed sources by priority, and comes back from one", async () => {
		const { run } = await renderApp({ guests: [templateSource(vi.fn())] });
		await run("add-workspace");

		const sources = createDialog().getByRole("button", { name: /folder|template/i });
		await expect.element(sources.nth(1)).toBeVisible();
		expect(sources.elements().map((source) => source.textContent)).toEqual([
			"TemplateStart from a template.",
			"Local folderUse folders on this computer, or create a new one.",
		]);

		await sources.nth(0).click();
		await expect
			.element(
				createDialog()
					.getByTestId("workspace-source-chosen")
					.getByText("Template", { exact: true }),
			)
			.toBeVisible();
		await createDialog().getByRole("button", { name: "Change how to start" }).click();
		await expect
			.element(createDialog().getByRole("heading", { name: "New workspace", exact: true }))
			.toBeVisible();
	});

	it("lets each source warm up once every time the dialog opens", async () => {
		const prepare = vi.fn();
		const { run } = await renderApp({ guests: [templateSource(vi.fn(), prepare)] });

		await run("add-workspace");
		await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
		await createDialog()
			.getByRole("button", { name: /Template/ })
			.click();
		await createDialog().getByRole("button", { name: "Change how to start" }).click();
		expect(prepare).toHaveBeenCalledTimes(1);

		await userEvent.keyboard("{Escape}");
		await expect.element(createDialog()).not.toBeInTheDocument();
		await run("add-workspace");
		await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
	});

	it("still opens when a source fails to warm up", async () => {
		const { run } = await renderApp({
			guests: [
				templateSource(vi.fn(), () => {
					throw new Error("boom");
				}),
			],
		});

		await run("add-workspace");

		await expect.element(createDialog().getByRole("button", { name: /Template/ })).toBeVisible();
	});

	it("creates through a source's own step and makes the workspace active", async () => {
		const create = vi.fn(async (details: NewFolderDetails) => ({
			...APP,
			id: "w-template",
			name: details.name,
		}));
		const { run, calls } = await renderApp({
			newFolderLocation: "/projects",
			guests: [templateSource(create)],
		});
		await run("add-workspace");
		await createDialog()
			.getByRole("button", { name: /Template/ })
			.click();
		await createDialog().getByRole("button", { name: "Green", exact: true }).click();

		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await vi.waitFor(() =>
			expect(create).toHaveBeenCalledWith({
				name: "starter",
				color: "#34D399",
				parentPath: "/projects",
			}),
		);
		await vi.waitFor(() => expect(calls.setActive).toHaveBeenCalledWith("w-template"));
		await expect.element(createDialog()).not.toBeInTheDocument();
	});

	it("locks the form while the source creates the workspace", async () => {
		let finish!: (workspace: Workspace) => void;
		const create = vi.fn(
			() =>
				new Promise<Workspace>((resolve) => {
					finish = resolve;
				}),
		);
		const { run } = await renderApp({
			newFolderLocation: "/projects",
			guests: [templateSource(create)],
		});
		await run("add-workspace");
		await createDialog()
			.getByRole("button", { name: /Template/ })
			.click();

		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await expect.element(createDialog().getByRole("button", { name: "Copying…" })).toBeDisabled();
		await expect.element(createDialog().getByTestId("new-folder-workspace-name")).toBeDisabled();
		await expect
			.element(createDialog().getByRole("button", { name: "Green", exact: true }))
			.toBeDisabled();
		await expect
			.element(createDialog().getByRole("button", { name: "Change how to start" }))
			.toBeDisabled();
		finish({ ...APP, id: "w-template" });
		await expect.element(createDialog()).not.toBeInTheDocument();
	});

	it("explains why a source couldn't create the workspace", async () => {
		const create = vi.fn(async () => {
			throw new Error("Run `gh auth login` first.");
		});
		const { run } = await renderApp({
			newFolderLocation: "/projects",
			guests: [templateSource(create)],
		});
		await run("add-workspace");
		await createDialog()
			.getByRole("button", { name: /Template/ })
			.click();

		await createDialog().getByRole("button", { name: "Create workspace" }).click();

		await expect.element(createDialog().getByText("Couldn't copy the template")).toBeVisible();
		await expect.element(createDialog().getByText("gh auth login")).toBeVisible();
		await expect
			.element(createDialog().getByRole("button", { name: "Create workspace" }))
			.toBeEnabled();
	});
});

describe("origin's active workspace", () => {
	const LEGACY_ACTIVE = "kilo-ui.active-workspace";

	it("makes the workspace origin had active active again, once", async () => {
		const { calls } = await renderApp({
			workspaces: [APP],
			localStorage: { [LEGACY_ACTIVE]: "w-app" },
		});
		await vi.waitFor(() => expect(calls.setActive).toHaveBeenCalledWith("w-app"));

		const seeded = { ...localStorage };
		const again = await renderApp({ workspaces: [APP], localStorage: seeded });
		expect(again.calls.setActive).not.toHaveBeenCalled();
	});

	it("waits for origin's workspaces to be imported", async () => {
		const { calls, host } = await renderApp({ localStorage: { [LEGACY_ACTIVE]: "w-1" } });
		expect(calls.setActive).not.toHaveBeenCalled();

		await host.main.kernelSdk.domainObjects
			.get(Workspaces)
			?.methods.create({ folders: [{ path: "/projects/app", isPrimary: true }] });

		await vi.waitFor(() => expect(calls.setActive).toHaveBeenCalledWith("w-1"));
	});
});

/** Onboarding opens on kilo.shell's work-style step, before the workspace step. */
async function passWorkStyleStep() {
	await expect
		.element(page.getByRole("heading", { name: "Choose how you want to work" }))
		.toBeVisible();
	await page.getByTestId("onboarding-continue").click();
}

describe("onboarding workspace step", () => {
	const onboardingSources = () => page.getByTestId("onboarding-workspace-step");
	const card = () => page.getByTestId("onboarding-card");

	it("offers every source first, then creates from local folders in the card", async () => {
		const { calls } = await renderApp({
			onboarding: true,
			pickedFolders: ["/projects/app"],
			guests: [templateSource(vi.fn())],
		});
		await passWorkStyleStep();
		await expect.element(page.getByRole("heading", { name: "Create a workspace" })).toBeVisible();
		await expect
			.element(onboardingSources().getByRole("button", { name: /Template/ }))
			.toBeVisible();
		await expect.element(page.getByTestId("onboarding-continue")).not.toBeInTheDocument();

		await onboardingSources()
			.getByRole("button", { name: /Local folder/ })
			.click();
		await expect
			.element(
				card().getByTestId("workspace-source-chosen").getByText("Local folder", { exact: true }),
			)
			.toBeVisible();
		await expect.element(page.getByTestId("onboarding-continue")).toBeDisabled();
		await card().getByTestId("workspace-folder-dropzone").click();
		await expect.element(card().getByText("app", { exact: true }).first()).toBeVisible();
		await page.getByTestId("onboarding-continue").click();

		await vi.waitFor(() =>
			expect(calls.create).toHaveBeenCalledWith(expect.objectContaining({ source: "onboarding" })),
		);
		await vi.waitFor(() => expect(calls.setActive).toHaveBeenCalledWith("w-1"));
		await expect.element(page.getByTestId("onboarding-overlay")).not.toBeInTheDocument();
		expect(page.getByRole("dialog", { name: /New workspace/ }).elements()).toEqual([]);
	});

	it("keeps the card in place while moving between screens, so they can animate", async () => {
		await renderApp({ onboarding: true, guests: [templateSource(vi.fn())] });
		await passWorkStyleStep();
		await expect.element(onboardingSources()).toBeVisible();
		const heading = page.getByRole("heading", { name: "Create a workspace" }).element();

		await onboardingSources()
			.getByRole("button", { name: /Template/ })
			.click();
		await expect.element(card().getByTestId("workspace-source-chosen")).toBeVisible();

		expect(page.getByRole("heading", { name: "Create a workspace" }).element()).toBe(heading);
	});

	it("explains a workspace that can't be created", async () => {
		const { failNextWith } = await renderApp({
			onboarding: true,
			pickedFolders: ["/projects/app"],
		});
		await passWorkStyleStep();
		await onboardingSources()
			.getByRole("button", { name: /Local folder/ })
			.click();
		await card().getByTestId("workspace-folder-dropzone").click();
		failNextWith("Workspace folders must be unique.");

		await page.getByTestId("onboarding-continue").click();

		await expect.element(page.getByText("Workspace folders must be unique.")).toBeVisible();
	});

	it("creates through another source's form in the card and moves on", async () => {
		const create = vi.fn(async (details: NewFolderDetails) => ({
			...APP,
			id: "w-template",
			name: details.name,
		}));
		const { calls } = await renderApp({
			onboarding: true,
			newFolderLocation: "/projects",
			guests: [templateSource(create)],
		});
		await passWorkStyleStep();

		await onboardingSources()
			.getByRole("button", { name: /Template/ })
			.click();
		await expect
			.element(card().getByTestId("workspace-source-chosen").getByText("Template", { exact: true }))
			.toBeVisible();
		await page.getByTestId("onboarding-continue").click();

		await vi.waitFor(() =>
			expect(create).toHaveBeenCalledWith(expect.objectContaining({ parentPath: "/projects" })),
		);
		await vi.waitFor(() => expect(calls.setActive).toHaveBeenCalledWith("w-template"));
		await expect.element(page.getByTestId("onboarding-overlay")).not.toBeInTheDocument();
	});

	it("changes how to start from the top of a source's form; Back is the previous step", async () => {
		await renderApp({ onboarding: true, guests: [templateSource(vi.fn())] });
		await passWorkStyleStep();
		await onboardingSources()
			.getByRole("button", { name: /Template/ })
			.click();
		await expect
			.element(card().getByTestId("workspace-source-chosen").getByText("Template", { exact: true }))
			.toBeVisible();

		await card().getByRole("button", { name: "Change how to start" }).click();
		await expect.element(onboardingSources()).toBeVisible();
		await onboardingSources()
			.getByRole("button", { name: /Template/ })
			.click();

		await page.getByTestId("onboarding-back").click();
		await expect
			.element(page.getByRole("heading", { name: "Choose how you want to work" }))
			.toBeVisible();
	});

	it("isn't offered when workspaces already exist", async () => {
		await renderApp({ onboarding: true, workspaces: [APP] });
		await passWorkStyleStep();

		await expect.element(page.getByTestId("onboarding-overlay")).not.toBeInTheDocument();
		expect(page.getByRole("heading", { name: "Create a workspace" }).elements()).toEqual([]);
	});
});

describe("Global AI settings", () => {
	const MODELS = {
		workspace: { model: null, smallModel: null, effort: null },
		global: { model: "anthropic/sonnet", smallModel: null, effort: null },
		defaultAgent: "code",
	};

	it("opens Models directly from an inherited model in workspace settings", async () => {
		await page.viewport(1280, 900);
		const { host } = await renderApp({ workspaces: [APP], models: MODELS });
		await host.renderer.commands.execute("kilo.work-sessions/edit-workspace", {
			workspaceId: "w-app",
			page: "models",
		});
		await expect.element(settings().getByRole("heading", { name: "Models" })).toBeVisible();

		const original = settings().element();
		await settings()
			.getByRole("button", { name: /Open Default model in global settings/i })
			.click();
		const models = page.getByTestId("global-models");
		await expect.element(models).toBeVisible();
		expect(original.isConnected).toBe(true);
		await models
			.getByRole("combobox", { name: "Default model", exact: true })
			.selectOptions("anthropic/opus");
		await page.getByTestId("settings-modal").getByTestId("settings-close").click();
		await expect.element(page.getByTestId("settings-modal")).not.toBeInTheDocument();
		await expect.element(settings().getByText("Global: anthropic/opus")).toBeVisible();
	});

	it("links workspace instruction files directly to Memory & Instructions", async () => {
		await page.viewport(1280, 900);
		const { host } = await renderApp({ workspaces: [APP], instructionFiles: [] });
		await host.renderer.commands.execute("kilo.work-sessions/edit-workspace", {
			workspaceId: APP.id,
			page: "memory",
		});
		await settings().getByRole("button", { name: "Open Global instruction files" }).click();
		await expect.element(page.getByTestId("global-instructions")).toBeVisible();
		await expect
			.element(page.getByTestId("settings-modal").getByTestId("settings-section-heading"))
			.toHaveTextContent("Memory & Instructions");
		await userEvent.keyboard("{Escape}");
		await expect.element(page.getByTestId("settings-modal")).not.toBeInTheDocument();
		await expect
			.element(settings().getByRole("heading", { name: "Memory & Instructions" }))
			.toBeVisible();
	});

	it("links workspace rules to the global Permissions section", async () => {
		await page.viewport(1280, 900);
		const { host } = await renderApp({
			workspaces: [APP],
			permissionRules: { workspace: [], global: [] },
		});
		await host.renderer.commands.execute("kilo.work-sessions/edit-workspace", {
			workspaceId: APP.id,
			page: "permissions",
		});
		await settings().getByRole("button", { name: "Add rule" }).click();
		const pattern = settings().getByRole("textbox", { name: "Pattern" });
		await pattern.fill("git status*");
		await settings().getByRole("button", { name: "Open Global Permissions" }).click();
		await expect.element(page.getByTestId("global-permissions")).toBeVisible();
		await page.getByTestId("settings-modal").getByTestId("settings-close").click();
		await expect.element(page.getByTestId("settings-modal")).not.toBeInTheDocument();
		await expect.element(pattern).toHaveValue("git status*");
	});

	it("shows AI sections in the sidebar and opens a workspace from its model override", async () => {
		await page.viewport(1280, 900);
		const { host } = await renderApp({
			workspaces: [APP],
			models: MODELS,
			overrides: { model: [{ workspaceId: "w-app", value: "anthropic/opus" }] },
		});
		await host.renderer
			.sdkFor("kilo.work-sessions")
			.domainObjects.get(Navigation)!
			.methods.openSettings({ section: "kilo.work-sessions/models" });
		const sidebar = page.getByTestId("settings-sidebar");
		await expect.element(sidebar.getByText("Memory & Instructions")).toBeVisible();
		await expect.element(sidebar.getByText("Permissions")).toBeVisible();
		await expect.element(sidebar.getByText("Global Defaults")).not.toBeInTheDocument();
		await page.getByTestId("global-models").getByTestId("global-default-overrides").click();
		await page.getByRole("button", { name: /App/ }).click();

		await expect.element(settings().getByRole("heading", { name: "Models" })).toBeVisible();
	});

	it("saves a global model without changing the workspace", async () => {
		await page.viewport(1280, 900);
		const { host, calls } = await renderApp({ workspaces: [APP], models: MODELS });
		await host.renderer
			.sdkFor("kilo.work-sessions")
			.domainObjects.get(Navigation)!
			.methods.openSettings({
				section: "kilo.work-sessions/models",
			});
		const models = page.getByTestId("global-models");

		await models
			.getByRole("combobox", { name: "Small model", exact: true })
			.selectOptions("anthropic/opus");

		await vi.waitFor(() =>
			expect(calls.setModels).toHaveBeenCalledWith({ smallModel: "anthropic/opus" }),
		);
		expect(calls.setModelsIn).toHaveBeenCalledWith(null);
	});

	it("sets the global commit prompt and shows who overrides the memory model", async () => {
		await page.viewport(1280, 900);
		const { host, calls } = await renderApp({
			workspaces: [APP],
			overrides: { memoryModel: [{ workspaceId: "w-app", value: "anthropic/opus" }] },
		});
		await host.renderer
			.sdkFor("kilo.work-sessions")
			.domainObjects.get(Navigation)!
			.methods.openSettings({
				section: "kilo.work-sessions/memory",
			});
		const model = page.getByRole("group", { name: "Memory model" });

		await expect.element(model.getByText("Overridden in 1")).toBeVisible();
		await page
			.getByRole("textbox", { name: "Commit message prompt" })
			.fill("Use Conventional Commits.");
		await userEvent.keyboard("{Tab}");

		await vi.waitFor(() =>
			expect(calls.setMemorySettings).toHaveBeenCalledWith({
				commitPrompt: "Use Conventional Commits.",
			}),
		);
	});
});
