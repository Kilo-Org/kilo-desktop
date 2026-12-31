// Boots kilo.notebook's main entry on a real main kernel (and a window), with
// stand-ins under the real manifests: kilo.core (its points, no server),
// kilo.work-sessions (work sessions and panes in memory, from
// src/test/sessions-host.ts), kilo.shell (its points) and a kilo.files-like
// opener; nteract's host service is src/test/fake-host-service.ts. Any
// stand-in can be left out to check kilo.notebook works without it.
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
	definePlugin,
	KernelDataCollection,
	type EmbeddedHostRegistration,
	type FlagValue,
	type KernelLogger,
	type PluginAssets,
	type PluginRegistration,
} from "@kilo-desktop/kernel";
import {
	createMemoryStorage,
	createTestHost,
	createTestKernelPair,
} from "@kilo-desktop/kernel/testing";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { CORE_DEFINITIONS, Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";
import environmentsManifest from "@kilo-desktop/plugin-environments/plugin.json";
import {
	ENVIRONMENTS_DEFINITIONS,
	WorkspaceConda,
	type CondaEnv,
	type CondaPackage,
	type WorkspaceChannelSummaryResult,
} from "@kilo-desktop/plugin-environments/contracts";
import shellManifest from "@kilo-desktop/plugin-shell/plugin.json";
import { SHELL_DEFINITIONS } from "@kilo-desktop/plugin-shell/contracts";
import { Panes, type Pane } from "@kilo-desktop/plugin-work-sessions/contracts";

import manifest from "../../plugin.json";
import { NOTEBOOK_DEFINITIONS, Notebooks } from "../contracts/index.js";
import { createFakeHostServices } from "../test/fake-host-service.js";
import { createSessionsHost, filesOpener, SESSION_ID } from "../test/sessions-host.js";
import { createNotebookMainEntry, type NotebookMainOptions } from "./entry.js";

export const NEW_ID = "11111111-2222-4333-8444-555555555555";
export const SOCKET_PATH = "/tmp/runtimed.sock";
export const RUNTIMED_NODE_ENTRY = "/app.asar.unpacked/node_modules/@runtimed/node/index.cjs";

export interface WorkspaceCondaStub {
	readonly channelSummary?: () =>
		| WorkspaceChannelSummaryResult
		| Promise<WorkspaceChannelSummaryResult>;
	readonly listEnvironments?: () => CondaEnv[] | Promise<CondaEnv[]>;
	readonly listPackages?: (input: {
		name?: string;
		prefix?: string;
	}) => CondaPackage[] | Promise<CondaPackage[]>;
	readonly createWorkspaceEnv?: (input: {
		name: string;
		packages?: string[] | undefined;
		channels?: string[] | undefined;
	}) => CondaEnv | Promise<CondaEnv>;
	readonly buildFromEnvironmentYml?: (input: {
		file: string;
		name?: string | undefined;
		prefix?: string | undefined;
		ensureIpykernel?: boolean | undefined;
		channels?: string[] | undefined;
	}) => CondaEnv | Promise<CondaEnv>;
	readonly installIntoTarget?: (input: {
		name?: string | undefined;
		prefix?: string | undefined;
		packages: string[];
		channels?: string[] | undefined;
	}) => void | Promise<void>;
	readonly addChannel?: (input: { channel: string }) => string[] | Promise<string[]>;
}

export interface BootOptions {
	readonly useDefaultSocket?: boolean;
	readonly panes?: readonly Pane[];
	readonly entry?: Partial<NotebookMainOptions>;
	readonly workspaceConda?: WorkspaceCondaStub | false;
	/** Leaves kilo.work-sessions (and the files opener) out. */
	readonly withoutWorkSessions?: boolean;
	readonly withoutCore?: boolean;
	readonly withoutShell?: boolean;
	readonly withoutEmbeddedHosts?: boolean;
	/** The files kilo.notebook ships; absent where the host has none. */
	readonly assets?: PluginAssets;
	/** Flag values, as the host's overrides. */
	readonly flags?: Readonly<Record<string, FlagValue>>;
	/** Data-collection consent (default: not allowed). */
	readonly allowed?: boolean;
	readonly logger?: KernelLogger;
}

const kernels: { stop(): Promise<void> }[] = [];
const directories: string[] = [];

/** Stops every kernel and removes every folder registered since the last call (an `afterEach`). */
export async function stopNotebookMains(): Promise<void> {
	await Promise.all(kernels.splice(0).map((kernel) => kernel.stop()));
	await Promise.all(
		directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
	);
}

/** Removes `directory` in the next {@link stopNotebookMains}. */
export function removeLater(directory: string): string {
	directories.push(directory);
	return directory;
}

/** kilo.notebook's main entry with its stand-ins, and a window. */
export async function bootNotebookMain(options: BootOptions = {}) {
	const services = createFakeHostServices();
	const sessions = createSessionsHost(options.panes ?? []);
	// kv stays in memory; the directory is real for files the plugin owns there
	// (the conda handover snapshot).
	const storage = createMemoryStorage(
		removeLater(await mkdtemp(path.join(os.tmpdir(), "notebook-storage-"))),
	);
	const embedded: EmbeddedHostRegistration[] = [];
	const stub = (registration: PluginRegistration, withEntry: boolean): PluginRegistration =>
		withEntry ? { ...registration, entry: definePlugin({ register() {} }) } : registration;
	const points = (withEntry: boolean): PluginRegistration[] => [
		...(options.withoutCore
			? []
			: [stub({ manifest: coreManifest, definitions: CORE_DEFINITIONS }, withEntry)]),
		...(options.withoutShell
			? []
			: [stub({ manifest: shellManifest, definitions: SHELL_DEFINITIONS }, withEntry)]),
	];
	const environmentsStub = options.workspaceConda;
	const environmentsRegistration: PluginRegistration | null =
		environmentsStub === false
			? null
			: {
					manifest: environmentsManifest,
					definitions: ENVIRONMENTS_DEFINITIONS,
					entry: definePlugin({
						register(sdk) {
							const channels = ["defaults"];
							const envs: CondaEnv[] = [];
							sdk.domainObjects.provide(WorkspaceConda, () => ({
								initialState: {},
								methods: {
									channelSummary: async () =>
										(await environmentsStub?.channelSummary?.()) ?? {
											available: true,
											channels: [...channels],
											channelPolicies: { channels: [] },
											envsDirs: ["/opt/conda/envs"],
										},
									listEnvironments: async () =>
										(await environmentsStub?.listEnvironments?.()) ?? [...envs],
									listPackages: async (input) => ({
										envName: input.name ?? input.prefix ?? "",
										packages: (await environmentsStub?.listPackages?.({
											...(input.name !== undefined ? { name: input.name } : {}),
											...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
										})) ?? [
											{ name: "ipykernel", version: "6.29.5", build: "0", channel: "defaults" },
										],
									}),
									createWorkspaceEnv: async (input) => {
										const environment = (await environmentsStub?.createWorkspaceEnv?.(input)) ?? {
											name: input.name,
											prefix: `/opt/conda/envs/${input.name}`,
										};
										envs.push(environment);
										return { jobId: "job-create", environment };
									},
									buildFromEnvironmentYml: async (input) => {
										const environment = (await environmentsStub?.buildFromEnvironmentYml?.(
											input,
										)) ?? {
											name: input.name ?? "proj",
											prefix: input.prefix ?? `/opt/conda/envs/${input.name ?? "proj"}`,
										};
										envs.push(environment);
										return { jobId: "job-file", environment };
									},
									installIntoTarget: async (input) => {
										await environmentsStub?.installIntoTarget?.(input);
										return {
											jobId: "job-install",
											envName: input.name ?? input.prefix ?? "",
											installed: [],
										};
									},
									addChannel: async (input) => {
										if (environmentsStub?.addChannel) {
											return environmentsStub.addChannel(input);
										}
										if (!channels.includes(input.channel)) channels.push(input.channel);
										return [...channels];
									},
									cancelJob: async ({ jobId }) => ({ jobId, cancelled: false }),
								},
							}));
						},
					}),
				};
	const { main, renderer } = await createTestKernelPair({
		main: [
			...points(true),
			...(environmentsRegistration ? [environmentsRegistration] : []),
			...(options.withoutWorkSessions ? [] : [sessions.registration, filesOpener]),
			{
				manifest,
				definitions: NOTEBOOK_DEFINITIONS,
				entry: createNotebookMainEntry({
					createHostService: services.create,
					...(options.useDefaultSocket ? {} : { socketPath: SOCKET_PATH }),
					warmStart: false,
					createId: () => NEW_ID,
					resolveRuntimedBinary: () => "/resources/runtimed/runtimed-nightly",
					resolveBundleRoot: () => "/resources/notebook",
					resolveRuntimedNodeEntry: () => RUNTIMED_NODE_ENTRY,
					...options.entry,
				}),
			},
		],
		renderer: [
			...points(false),
			{ manifest, definitions: NOTEBOOK_DEFINITIONS, entry: definePlugin({ register() {} }) },
		],
		host: createTestHost(options.flags ? { flagOverrides: options.flags } : {}),
		mainHostServices: (pluginId) =>
			pluginId === manifest.id
				? {
						storage,
						...(options.assets ? { assets: options.assets } : {}),
						...(options.withoutEmbeddedHosts
							? {}
							: {
									embeddedHosts: {
										register: (registration: EmbeddedHostRegistration) => {
											embedded.push(registration);
											return () => undefined;
										},
									},
								}),
					}
				: { storage: createMemoryStorage(`/memory/${pluginId}`) },
		...(options.logger ? { logger: options.logger } : {}),
	});
	kernels.push(main);
	main.kernelSdk.domainObjects.provide(KernelDataCollection, () => ({
		initialState: {
			choice: true,
			allowed: options.allowed ?? false,
			installationId: "install",
			environment: "development",
		},
		methods: { setChoice: () => undefined },
	}));
	await main.flush();
	const notebooks = main.kernelSdk.domainObjects.get(Notebooks)!;
	const panes = () => main.kernelSdk.domainObjects.get(Panes)!;
	const paneOf = (paneId: string) => sessions.panes().panes.find((pane) => pane.id === paneId);
	const tool = (id: string) =>
		main.kernelSdk.extensions
			.list(Tool)
			.find((contribution) => contribution.key === `kilo.notebook/${id}`)!;
	const callTool = (id: string, input: unknown = {}, workSessionId: string | null = SESSION_ID) => {
		const context: ToolCallContext = {
			chatId: workSessionId ? "chat" : null,
			workSessionId,
			workspaceId: null,
			callId: "call_1",
			external: false,
			signal: new AbortController().signal,
		};
		const { implementation } = tool(id);
		return Promise.resolve().then(() =>
			implementation!.run(implementation!.input.parse(input), context),
		);
	};
	return {
		main,
		renderer,
		services,
		sessions,
		storage,
		embedded,
		notebooks,
		panes,
		paneOf,
		tool,
		callTool,
	};
}

/** A logger recording warnings and errors. */
export function recordingLogger() {
	const warnings: unknown[][] = [];
	const errors: unknown[][] = [];
	const logger: KernelLogger = {
		debug: () => {},
		info: () => {},
		warn: (...args) => void warnings.push(args),
		error: (...args) => void errors.push(args),
	};
	return { logger, warnings, errors };
}
