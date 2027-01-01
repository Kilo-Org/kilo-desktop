import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { KernelClipboard, KernelError, KernelOs, type PluginSdk } from "@kilo-desktop/kernel";
import {
	Chats,
	KiloConfigInspection,
	type ConfigInspectionSnapshot,
	type InspectConfigInput,
} from "@kilo-desktop/plugin-core/contracts";
import { developer as developerPlugin } from "@kilo-desktop/plugin-developer/testing";
import {
	expectSettingTargets,
	renderShell,
	type GuestPlugin,
} from "@kilo-desktop/plugin-shell/testing";
import {
	WORK_SESSIONS_DEFINITIONS,
	Workspaces,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";

import manifest from "../../plugin.json";
import { CONFIG_EXPLORER_DEFINITIONS } from "../contracts";
import { configExplorerMainEntry } from "../main";
import { configExplorerWebEntry } from "./index";
import { CONFIG_EXPLORER_VISIBLE_STORAGE_KEY, configExplorerVisibility } from "./visibility";

const RAIL_ICON = "right-sidebar-panel-kilo.config-explorer/config-explorer";

const configExplorerPlugin: GuestPlugin = {
	manifest,
	definitions: CONFIG_EXPLORER_DEFINITIONS,
	main: configExplorerMainEntry,
	web: configExplorerWebEntry,
};

function makeSnapshot(input?: InspectConfigInput): ConfigInspectionSnapshot {
	const hasProject = Boolean(input?.directory);
	const hasChat = Boolean(input?.chatId);
	return {
		inspectedAt: 1_700_000_000_000,
		serverStatus: { status: "ready", version: "7.8.40" },
		userGlobal: {
			path: "/Users/dev/.config/kilo/kilo.jsonc",
			exists: true,
			config: {
				permission: {
					bash: "allow",
					desktop_environments_conda_envs_create: "allow",
				},
				agent: {
					reviewer: {
						permission: { edit: "deny" },
					},
				},
				indexing: {
					kilo: { baseUrl: "https://user-override.example" },
				},
			},
			rawRedacted: JSON.stringify(
				{
					permission: { bash: "allow" },
					indexing: { kilo: { baseUrl: "https://user-override.example" } },
				},
				undefined,
				2,
			),
		},
		project: hasProject
			? {
					path: `${input!.directory}/.kilo/kilo.json`,
					exists: true,
					config: {
						permission: { suggest: "allow" },
						indexing: { kilo: { baseUrl: "https://project.example" } },
					},
					rawRedacted: JSON.stringify({ permission: { suggest: "allow" } }, undefined, 2),
				}
			: null,
		configDir: {
			directory: "/app/config/kilo",
			path: "/app/config/kilo/kilo.jsonc",
			exists: true,
			config: {
				permission: { suggest: "deny" },
				mcp: {
					desktop: {
						type: "remote",
						url: "{env:KILO_DESKTOP_WEBMCP_URL}",
						headers: { Authorization: "Bearer {env:KILO_DESKTOP_WEBMCP_TOKEN}" },
					},
				},
			},
			rawRedacted: JSON.stringify({ permission: { suggest: "deny" } }, undefined, 2),
			owners: {
				"permission:suggest": "kilo.agent",
				"mcp:desktop": "kilo.agent",
			},
		},
		inlineContent: {
			source: "live",
			config: {
				indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
				permission: {
					"bash*": {
						"tar *": "ask",
						"unzip *": "ask",
					},
				},
				plugin: ["file:///app/kilo-plugins/caller-context.js"],
			},
			rawRedacted: JSON.stringify(
				{
					indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
					permission: { "bash*": { "tar *": "ask", "unzip *": "ask" } },
				},
				undefined,
				2,
			),
		},
		liveConfig: {
			status: "loaded",
			config: {
				mcp: {
					desktop: {
						type: "remote",
						url: "http://127.0.0.1:54321/mcp",
						headers: { Authorization: "[REDACTED]" },
					},
				},
				agent: {
					reviewer: {
						permission: { edit: "deny" },
					},
				},
				indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
				plugin: ["@kilocode/kilo-indexing", "file:///app/kilo-plugins/caller-context.js"],
				model: "anthropic/claude-sonnet-4-5",
			},
			rawRedacted: JSON.stringify(
				{
					plugin: ["@kilocode/kilo-indexing", "file:///app/kilo-plugins/caller-context.js"],
					model: "anthropic/claude-sonnet-4-5",
				},
				undefined,
				2,
			),
		},
		agents: {
			status: "loaded",
			agents: [
				{
					name: "code",
					displayName: "Code",
					mode: "primary",
					native: true,
					permission: [
						{ permission: "*", pattern: "*", action: "allow" },
						{ permission: "suggest", pattern: "*", action: "allow" },
						{ permission: "bash", pattern: "*", action: "allow" },
						{
							permission: "desktop_environments_conda_envs_create",
							pattern: "*",
							action: "allow",
						},
						{ permission: "suggest", pattern: "*", action: "deny" },
						{ permission: "bash*", pattern: "tar *", action: "ask" },
						{ permission: "bash*", pattern: "unzip *", action: "ask" },
					],
				},
				{
					name: "plan",
					displayName: "Plan",
					mode: "primary",
					native: true,
					permission: [
						{ permission: "*", pattern: "*", action: "allow" },
						{ permission: "read", pattern: "*", action: "allow" },
						{ permission: "grep", pattern: "*", action: "allow" },
						{ permission: "glob", pattern: "*", action: "allow" },
						{ permission: "bash", pattern: "*", action: "allow" },
						{
							permission: "desktop_environments_conda_envs_create",
							pattern: "*",
							action: "allow",
						},
						{ permission: "suggest", pattern: "*", action: "deny" },
						{ permission: "bash*", pattern: "tar *", action: "ask" },
						{ permission: "bash*", pattern: "unzip *", action: "ask" },
						// Built-in plan overrides after top-level L2-L5 config
						{ permission: "*", pattern: "*", action: "deny" },
						{ permission: "edit", pattern: "*", action: "deny" },
						{ permission: "edit", pattern: ".kilo/plans/*.md", action: "allow" },
					],
				},
			],
		},
		sessionPermission: hasChat
			? {
					chatId: input!.chatId!,
					title: "Deploy checks",
					directory: "/work/repo",
					status: "loaded",
					rules: [
						{
							permission: "desktop_environments_conda_envs_create",
							pattern: "*",
							action: "ask",
						},
					],
				}
			: null,
		desktopTools: [
			{
				key: "kilo.environments/conda_envs_create",
				pluginId: "kilo.environments",
				wireName: "desktop_environments_conda_envs_create",
				title: "Create conda environment",
				approval: "ask",
				readOnly: false,
				destructive: false,
				requiresSignIn: false,
			},
			{
				key: "kilo.files/open",
				pluginId: "kilo.files",
				wireName: "desktop_files_open",
				title: "Open file",
				approval: "auto",
				readOnly: true,
				destructive: false,
				requiresSignIn: false,
			},
		],
	};
}

interface BootOptions {
	readonly developer?: boolean;
	readonly includeCore?: boolean;
	readonly inspect?: (input?: InspectConfigInput) => Promise<ConfigInspectionSnapshot>;
}

async function bootExplorer(options: BootOptions = {}) {
	await page.viewport(1440, 960);
	localStorage.removeItem(CONFIG_EXPLORER_VISIBLE_STORAGE_KEY);
	configExplorerVisibility.load();
	const developer = options.developer ?? true;
	const includeCore = options.includeCore ?? true;
	const inspectSpy = vi.fn(
		options.inspect ?? (async (input?: InspectConfigInput) => makeSnapshot(input)),
	);
	const showItemInFolder = vi.fn();
	const writeText = vi.fn();

	const registerCore = (sdk: PluginSdk) => {
		sdk.context.set("termsAccepted", true);
		if (!includeCore) return;
		sdk.domainObjects.provide(KiloConfigInspection, () => ({
			initialState: {},
			methods: {
				inspect: (input) => inspectSpy(input),
			},
		}));
		sdk.domainObjects.provide(Chats, () => ({
			initialState: {
				chats: {
					ses_1: {
						id: "ses_1",
						title: "Deploy checks",
						parentId: null,
						directory: "/work/repo",
						workSessionId: null,
						workspaceId: null,
						worktreeBranch: null,
						workspaceFolders: [],
						createdAt: 100,
						updatedAt: 200,
						activity: {
							status: "idle" as const,
							pendingPermissionIds: [],
							pendingQuestionIds: [],
						},
					},
				},
				ready: true,
				declinedSignInTools: [],
			},
			methods: {
				create: async () => {
					throw new Error("unused");
				},
				setWorktreeBranch: async () => {},
				fork: async () => {
					throw new Error("unused");
				},
				chatConfig: async () => ({ instructions: [], permissions: [], disableTools: [] }),
				rename: async () => {},
				delete: async () => {},
				prompt: async () => {},
				abort: async () => {},
				setArchived: async () => {},
				permissionRequests: async () => [],
				replyPermission: async () => {},
				replyQuestion: async () => {},
				rejectQuestion: async () => {},
				declineSignInTools: async () => {},
				refreshPendingWakeups: async () => false,
				expirePendingWakeups: async () => {},
			},
		}));
	};

	const workspacesStub: GuestPlugin = {
		manifest: workSessionsManifest,
		definitions: WORK_SESSIONS_DEFINITIONS,
		main: {
			register: (sdk: PluginSdk) => {
				sdk.domainObjects.provide(Workspaces, () => ({
					initialState: {
						workspaces: [
							{
								id: "ws_1",
								name: "Acme Repo",
								createdAt: 1,
								updatedAt: 1,
								folders: [
									{
										id: "folder_1",
										path: "/work/repo",
										isPrimary: true,
										position: 0,
									},
								],
							},
						],
						activeId: "ws_1",
						unavailableFolderIds: [],
					},
					methods: {
						create: async () => {
							throw new Error("unused");
						},
						update: async () => {
							throw new Error("unused");
						},
						remove: async () => ({ deleted: false }),
						setActive: async () => {},
						authorize: async ({ path }) => ({ allowed: path === "/work/repo" }),
						checkFolders: async () => {},
						newFolderLocation: async () => ({ path: null }),
						newFolderPath: async () => ({ path: "/work/repo" }),
						rememberNewFolderLocation: async () => {},
						revealInFileManager: async () => ({ revealed: true }),
					},
				}));
			},
		},
	};

	const guests = [developerPlugin, configExplorerPlugin, ...(includeCore ? [workspacesStub] : [])];
	const host = await renderShell(guests, { flags: { developer }, core: registerCore });

	host.main.kernelSdk.domainObjects.provide(KernelOs, () => ({
		initialState: {},
		methods: {
			openExternal: () => true,
			showItemInFolder: ({ path }) => showItemInFolder(path),
			showLogs: () => ({ revealed: true }),
			logFilePath: () => "/logs/app.log",
		},
	}));
	host.main.kernelSdk.domainObjects.provide(KernelClipboard, () => ({
		initialState: {},
		methods: {
			writeText: ({ text }) => writeText(text),
		},
	}));

	return { host, inspectSpy, showItemInFolder, writeText };
}

async function openConfigExplorerPanel() {
	configExplorerVisibility.set(true);
	await expect.element(page.getByTestId(RAIL_ICON)).toBeVisible();
	await page.getByTestId(RAIL_ICON).click();
	await expect.element(page.getByTestId("config-explorer-panel")).toBeVisible();
}

describe("kilo.config-explorer", () => {
	it("is hidden when the developer flag is off", async () => {
		const { host } = await bootExplorer({ developer: false });
		await page.getByTestId("nav-settings").click();
		await expect.element(page.getByTestId("settings-section-nav")).toBeVisible();
		await expect.element(page.getByTestId("settings-section-tools")).not.toBeInTheDocument();
		await expect.element(page.getByTestId(RAIL_ICON)).not.toBeInTheDocument();
		expect(host.main.pluginState("kilo.config-explorer")).toBe("inactive");
	});

	it("stays hidden from the right sidebar until toggled on in Settings → Developer → Tools", async () => {
		const { host } = await bootExplorer();
		await expect.element(page.getByTestId(RAIL_ICON)).not.toBeInTheDocument();

		await page.getByTestId("nav-settings").click();
		await page.getByTestId("settings-section-tools").click();
		await expect.element(page.getByTestId("config-explorer-tool-row")).toBeVisible();
		await page.getByTestId("config-explorer-visible-toggle").click();
		await expect
			.element(page.getByTestId("config-explorer-visible-toggle"))
			.toHaveAttribute("aria-checked", "true");
		await expect.element(page.getByTestId(RAIL_ICON)).toBeVisible();

		await expectSettingTargets(host.renderer, "kilo.config-explorer");
	});

	it("renders the unified layer chips, provenance permissions, trace evaluator, config tab, and raw layers in the right sidebar", async () => {
		const { inspectSpy, showItemInFolder, writeText } = await bootExplorer();
		await openConfigExplorerPanel();

		// Single chip row shows All layers + L1..L8; selecting L4 reveals file via KernelOs
		await expect.element(page.getByTestId("config-explorer-layer-all")).toBeVisible();
		await expect.element(page.getByTestId("config-explorer-layer-builtin")).toBeVisible();
		await expect.element(page.getByTestId("config-explorer-layer-config-dir")).toBeVisible();
		await expect.element(page.getByTestId("config-explorer-layer-inline-content")).toBeVisible();
		await expect.element(page.getByTestId("config-explorer-layer-runtime-approved")).toBeVisible();

		await page.getByTestId("config-explorer-layer-config-dir").click();
		await expect
			.element(page.getByTestId("config-explorer-tab-permissions"))
			.toHaveTextContent("Permissions (1)");
		await expect
			.element(page.getByTestId("config-explorer-tab-config"))
			.toHaveTextContent("Config (1)");
		await page.getByTestId("config-explorer-reveal-config-dir").click();
		await expect.poll(() => showItemInFolder.mock.calls.length).toBe(1);
		expect(showItemInFolder).toHaveBeenCalledWith("/app/config/kilo/kilo.jsonc");
		await page.getByTestId("config-explorer-layer-all").click();

		// Open Trace tab: bash + tar -xf x.tar -> ask from Layer 5 KILO_CONFIG_CONTENT
		await page.getByTestId("config-explorer-tab-trace").click();
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-action"))
			.toHaveTextContent("ask");
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-layer"))
			.toHaveTextContent("L5 KILO_CONFIG_CONTENT");

		// Select workspace folder + chat via scope bar and verify re-inspection
		await page.getByTestId("config-explorer-workspace-select").click();
		await page.getByRole("option", { name: "Acme Repo" }).click();
		await expect
			.poll(() =>
				inspectSpy.mock.calls.some(
					([arg]) => arg?.directory === "/work/repo" && arg?.chatId === undefined,
				),
			)
			.toBe(true);

		await page.getByTestId("config-explorer-chat-select").click();
		await page.getByRole("option", { name: "Deploy checks" }).click();
		await expect
			.poll(() =>
				inspectSpy.mock.calls.some(
					([arg]) => arg?.directory === "/work/repo" && arg?.chatId === "ses_1",
				),
			)
			.toBe(true);

		// Switch trace evaluator to a live desktop tool and verify Layer 7 session.permission wins
		await page.getByTestId("config-explorer-trace-tool-select").click();
		await page.getByRole("option", { name: /desktop_environments_conda_envs_create/ }).click();
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-action"))
			.toHaveTextContent("ask");
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-layer"))
			.toHaveTextContent("L7 session.permission");

		// Choosing "Custom permission…" while a tool is selected clears and focuses the permission input
		await page.getByTestId("config-explorer-trace-tool-select").click();
		await page.getByRole("option", { name: "Custom permission…" }).click();
		await expect
			.element(page.getByTestId("config-explorer-trace-permission-input"))
			.toHaveValue("");
		await expect.element(page.getByTestId("config-explorer-trace-permission-input")).toHaveFocus();

		// Switch to Permissions tab & filter to `suggest`: winning L4 rule shows compact `L4` badge with crossed-out L1 & L3 losers underneath
		await page.getByTestId("config-explorer-tab-permissions").click();
		await page.getByTestId("config-explorer-permissions-search").fill("suggest");
		await expect
			.element(page.getByTestId("config-explorer-rule-layer-badge"))
			.toHaveTextContent("L4");
		await expect.element(page.getByTestId("config-explorer-shadowed-list")).toBeVisible();

		// Switch to Config tab and inspect merged `indexing` & `mcp` sections + shadowed lower layers
		await page.getByTestId("config-explorer-tab-config").click();
		await expect.element(page.getByTestId("config-explorer-section-indexing")).toBeVisible();
		await expect.element(page.getByTestId("config-explorer-section-mcp")).toBeVisible();
		await page.getByTestId("config-explorer-config-shadowed-toggle").click();
		await expect.element(page.getByTestId("config-explorer-config-shadowed-list")).toBeVisible();

		// Switch to Raw Layers tab; unified chip row filters directly to Layer 5 and Layer 8
		await page.getByTestId("config-explorer-tab-raw").click();
		await page.getByTestId("config-explorer-layer-inline-content").click();
		await expect
			.poll(
				() =>
					page.getByTestId("config-explorer-raw-json-inline-content").element().textContent ?? "",
			)
			.toContain("https://api.kilo.ai");
		await page.getByTestId("config-explorer-raw-copy-inline-content").click();
		await expect.poll(() => writeText.mock.calls.length).toBe(1);

		await page.getByTestId("config-explorer-layer-runtime-approved").click();
		await expect
			.poll(() => page.getByTestId("config-explorer-raw-runtime-note").element().textContent ?? "")
			.toContain("Always allow");

		// Switch Agent to `reviewer` and verify Layer 6 chip becomes active
		await page.getByTestId("config-explorer-agent-select").click();
		await page.getByRole("option", { name: "reviewer" }).click();
		await expect
			.element(page.getByTestId("config-explorer-layer-agent"))
			.toHaveAttribute("data-layer-status", "active");

		// Select L2 User global chip in Raw Layers, then reset to All layers
		await page.getByTestId("config-explorer-layer-user-global").click();
		await expect
			.poll(
				() => page.getByTestId("config-explorer-raw-json-user-global").element().textContent ?? "",
			)
			.toContain("https://user-override.example");

		await page.getByTestId("config-explorer-tab-permissions").click();
		await page.getByTestId("config-explorer-permissions-search").fill("");
		await page.getByTestId("config-explorer-layer-all").click();

		// Action filter pills & trace preset buttons & Refresh
		await page.getByTestId("config-explorer-action-filter-deny").click();
		await page.getByTestId("config-explorer-action-filter-all").click();
		await page.getByTestId("config-explorer-tab-trace").click();
		await page.getByTestId("config-explorer-trace-preset-suggest").click();
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-action"))
			.toHaveTextContent("deny");

		const beforeRefresh = inspectSpy.mock.calls.length;
		await page.getByTestId("config-explorer-refresh").click();
		await expect.poll(() => inspectSpy.mock.calls.length).toBeGreaterThan(beforeRefresh);
	});

	it("renders a graceful fallback when kilo.core is absent", async () => {
		await bootExplorer({ includeCore: false });
		await openConfigExplorerPanel();
		await expect.element(page.getByTestId("config-explorer-unavailable")).toBeVisible();
	});

	it("displays an error alert when inspection fails", async () => {
		await bootExplorer({
			inspect: async () => {
				throw new KernelError("INTERNAL", "inspection failed");
			},
		});
		await openConfigExplorerPanel();
		await expect
			.element(page.getByTestId("config-explorer-error"))
			.toHaveTextContent("inspection failed");
	});

	it("clears the previous scope snapshot when switching to a workspace whose inspection fails", async () => {
		await bootExplorer({
			inspect: async (input) => {
				if (input?.directory) {
					throw new KernelError("PERMISSION_DENIED", "workspace inspection denied");
				}
				return makeSnapshot(input);
			},
		});
		await openConfigExplorerPanel();
		await expect.element(page.getByTestId("config-explorer-layer-waterfall")).toBeVisible();

		await page.getByTestId("config-explorer-workspace-select").click();
		await page.getByRole("option", { name: "Acme Repo" }).click();

		await expect
			.element(page.getByTestId("config-explorer-error"))
			.toHaveTextContent("workspace inspection denied");
		await expect
			.element(page.getByTestId("config-explorer-layer-waterfall"))
			.not.toBeInTheDocument();
	});

	it("surfaces built-in agent overrides in L6, collapses large shadowed lists, and traces them when switching to plan", async () => {
		await bootExplorer();
		await openConfigExplorerPanel();

		await page.getByTestId("config-explorer-agent-select").click();
		await page.getByRole("option", { name: "plan" }).click();

		await expect
			.element(page.getByTestId("config-explorer-layer-agent"))
			.toHaveAttribute("data-layer-status", "active");

		// Large shadowed list on `* : * -> deny` collapses behind a toggle button
		await page.getByTestId("config-explorer-layer-agent").click();
		await expect.element(page.getByTestId("config-explorer-shadowed-toggle")).toBeVisible();
		await page.getByTestId("config-explorer-shadowed-toggle").click();
		await expect.element(page.getByTestId("config-explorer-shadowed-list")).toBeVisible();

		// Trace evaluates `edit` on source code as L6 deny, and plan markdown as L6 allow
		await page.getByTestId("config-explorer-tab-trace").click();
		await page.getByTestId("config-explorer-trace-permission-input").fill("edit");
		await page.getByTestId("config-explorer-trace-pattern-input").fill("src/app.ts");
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-action"))
			.toHaveTextContent("deny");
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-layer"))
			.toHaveTextContent("L6 Agent");

		await page.getByTestId("config-explorer-trace-pattern-input").fill(".kilo/plans/design.md");
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-action"))
			.toHaveTextContent("allow");
		await expect
			.element(page.getByTestId("config-explorer-trace-winner-layer"))
			.toHaveTextContent("L6 Agent");
	});

	it("reconciles Config tab with live GET /config, flags disk drift, and renders effective server JSON in Raw layers", async () => {
		await bootExplorer({
			inspect: async (input) => {
				const base = makeSnapshot(input);
				return {
					...base,
					userGlobal: {
						...base.userGlobal,
						config: {
							...base.userGlobal.config,
							// Disk edited after server started -> drift against liveConfig.model
							model: "anthropic/claude-opus-4-6",
						},
					},
				};
			},
		});
		await openConfigExplorerPanel();

		await page.getByTestId("config-explorer-tab-config").click();
		// Built-in plugin surfaced from GET /config alongside Desktop L5 plugin
		await expect.element(page.getByText("@kilocode/kilo-indexing")).toBeVisible();
		// Drift badge appears on model when disk model differs from running server's GET /config
		const modelSection = page.getByTestId("config-explorer-section-model");
		await expect
			.element(modelSection.getByTestId("config-explorer-drift-badge"))
			.toHaveTextContent("Server ≠ disk");
		await expect.element(modelSection.getByText('"anthropic/claude-sonnet-4-5"')).toBeVisible();
		await expect.element(modelSection.getByTestId("config-explorer-disk-diff")).toBeVisible();

		// Raw layers tab shows the live redacted GET /config card
		await page.getByTestId("config-explorer-tab-raw").click();
		await expect.element(page.getByTestId("config-explorer-raw-live-config")).toBeVisible();
	});

	it("surfaces liveConfig.error in Raw layers when GET /config is unavailable", async () => {
		await bootExplorer({
			inspect: async (input) => ({
				...makeSnapshot(input),
				liveConfig: {
					status: "unavailable",
					config: null,
					rawRedacted: null,
					error: "GET /config timed out",
				},
			}),
		});
		await openConfigExplorerPanel();

		await page.getByTestId("config-explorer-tab-raw").click();
		await expect
			.element(
				page
					.getByTestId("config-explorer-raw-live-config-error")
					.getByText("GET /config timed out"),
			)
			.toBeVisible();
	});
});
