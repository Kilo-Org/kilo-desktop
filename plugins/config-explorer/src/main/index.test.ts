import { describe, expect, it, vi } from "vitest";

import { createTestHost, createTestKernelPair, testPlugin } from "@kilo-desktop/kernel/testing";
import {
	CORE_DEFINITIONS,
	KiloConfigInspection,
	type ConfigInspectionSnapshot,
} from "@kilo-desktop/plugin-core/contracts";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import {
	WORK_SESSIONS_DEFINITIONS,
	Workspaces,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";

import manifest from "../../plugin.json";
import { CONFIG_EXPLORER_DEFINITIONS, ConfigExplorerInspector } from "../contracts";
import { configExplorerMainEntry } from "./index";

function stubSnapshot(): ConfigInspectionSnapshot {
	return {
		inspectedAt: 1,
		serverStatus: { status: "ready", version: "1.0.0" },
		userGlobal: { path: "/global/kilo.jsonc", exists: false, config: null, rawRedacted: null },
		project: null,
		configDir: {
			directory: "/app/config",
			path: "/app/config/kilo.jsonc",
			exists: false,
			config: null,
			rawRedacted: null,
			owners: {},
		},
		inlineContent: { source: "live", config: {}, rawRedacted: "{}" },
		liveConfig: { status: "loaded", config: {}, rawRedacted: "{}" },
		agents: { status: "loaded", agents: [] },
		sessionPermission: null,
		desktopTools: [],
	};
}

async function bootMain(
	options: {
		authorizedDirectories?: readonly string[];
		includeWorkspaces?: boolean;
		includeCore?: boolean;
	} = {},
) {
	const allowed = new Set(options.authorizedDirectories ?? ["/work/repo"]);
	const includeWorkspaces = options.includeWorkspaces ?? true;
	const includeCore = options.includeCore ?? true;
	const coreInspect = vi.fn(async () => stubSnapshot());
	const authorize = vi.fn(
		async ({ path, rule }: { readonly path: string; readonly rule: string }) => ({
			allowed: rule === "folder" && allowed.has(path),
		}),
	);

	const developerFlag = testPlugin("kilo.developer", {
		manifest: {
			contributes: {
				extensions: {
					"kernel/flag": [{ id: "developer", description: "Developer tools.", default: true }],
				},
			},
		},
	});

	const coreStub = {
		manifest: coreManifest,
		definitions: CORE_DEFINITIONS,
		entry: {
			register: (sdk: Parameters<NonNullable<typeof configExplorerMainEntry.register>>[0]) => {
				if (!includeCore) return;
				sdk.domainObjects.provide(KiloConfigInspection, () => ({
					initialState: {},
					methods: { inspect: coreInspect },
				}));
			},
		},
	};

	const workspacesStub = {
		manifest: workSessionsManifest,
		definitions: WORK_SESSIONS_DEFINITIONS,
		entry: {
			register: (sdk: Parameters<NonNullable<typeof configExplorerMainEntry.register>>[0]) => {
				if (!includeWorkspaces) return;
				sdk.domainObjects.provide(Workspaces, () => ({
					initialState: { workspaces: [], activeId: null, unavailableFolderIds: [] },
					methods: {
						create: async () => {
							throw new Error("unused");
						},
						update: async () => {
							throw new Error("unused");
						},
						remove: async () => ({ deleted: false }),
						setActive: async () => {},
						authorize,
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

	const otherPlugin = testPlugin("acme.other", {});

	const pair = await createTestKernelPair({
		host: createTestHost(),
		main: [
			developerFlag,
			coreStub,
			workspacesStub,
			otherPlugin,
			{
				manifest,
				definitions: CONFIG_EXPLORER_DEFINITIONS,
				entry: configExplorerMainEntry,
			},
		],
		renderer: [
			{
				manifest,
				definitions: CONFIG_EXPLORER_DEFINITIONS,
				entry: { register() {} },
			},
		],
	});

	return { pair, coreInspect, authorize };
}

describe("kilo.config-explorer main entry", () => {
	it("authorizes workspace folders with rule 'folder' before forwarding to kilo.core/config-inspection", async () => {
		const { pair, coreInspect, authorize } = await bootMain({
			authorizedDirectories: ["/work/repo"],
		});
		try {
			const inspector = pair.renderer
				.sdkFor("kilo.config-explorer")
				.domainObjects.get(ConfigExplorerInspector)!;

			await expect(inspector.methods.inspect({ directory: "/work/repo" })).resolves.toMatchObject({
				serverStatus: { status: "ready" },
			});
			expect(authorize).toHaveBeenCalledWith(
				{ path: "/work/repo", rule: "folder" },
				expect.anything(),
			);
			expect(coreInspect).toHaveBeenCalledWith({ directory: "/work/repo" }, expect.anything());

			await expect(inspector.methods.inspect({ directory: "/etc/secret" })).rejects.toMatchObject({
				code: "PERMISSION_DENIED",
			});
			expect(authorize).toHaveBeenCalledWith(
				{ path: "/etc/secret", rule: "folder" },
				expect.anything(),
			);
			expect(coreInspect).toHaveBeenCalledTimes(1);
		} finally {
			await pair.main.stop();
		}
	});

	it("returns UNAVAILABLE when workspaces or kilo.core inspection are missing", async () => {
		const { pair: noWsPair } = await bootMain({ includeWorkspaces: false });
		try {
			const inspector = noWsPair.renderer
				.sdkFor("kilo.config-explorer")
				.domainObjects.get(ConfigExplorerInspector)!;
			await expect(inspector.methods.inspect({ directory: "/work/repo" })).rejects.toMatchObject({
				code: "UNAVAILABLE",
			});
		} finally {
			await noWsPair.main.stop();
		}

		const { pair: noCorePair } = await bootMain({ includeCore: false });
		try {
			const inspector = noCorePair.renderer
				.sdkFor("kilo.config-explorer")
				.domainObjects.get(ConfigExplorerInspector)!;
			await expect(inspector.methods.inspect(undefined)).rejects.toMatchObject({
				code: "UNAVAILABLE",
			});
		} finally {
			await noCorePair.main.stop();
		}
	});

	it("rejects calls from other plugins", async () => {
		const { pair } = await bootMain();
		try {
			const otherInspector = pair.main
				.sdkFor("acme.other")
				.domainObjects.get(ConfigExplorerInspector)!;
			await expect(otherInspector.methods.inspect(undefined)).rejects.toMatchObject({
				code: "PERMISSION_DENIED",
			});
		} finally {
			await pair.main.stop();
		}
	});
});
