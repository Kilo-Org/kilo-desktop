import { execFile } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from "jsonc-parser";

import { randomUUID } from "node:crypto";

import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";
import { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import {
	WorkspaceConfig,
	Workspaces,
	type GlobalOverrides,
	type InstructionFile,
	type MemorySettings,
	type PermissionRules,
	type WorkspaceModels,
	type WorkspaceConfigOverride,
	type WorkspaceConfigSummary,
} from "../../contracts/model";
import { permissionDecisionLog, permissionRulesIn, toolPermissionAfter } from "./permissions";

const run = promisify(execFile);

/** Where the Kilo CLI looks for a project's config, most specific first. */
const CONFIG_CANDIDATES = [
	"kilo.jsonc",
	"kilo.json",
	".kilo/kilo.jsonc",
	".kilo/kilo.json",
	"opencode.jsonc",
	"opencode.json",
];

/** Instruction files the Kilo CLI picks up by name, in a project and in the global config directory. */
const DISCOVERED_WORKSPACE_FILES = ["AGENTS.md", "CLAUDE.md", "CONTEXT.md"];
const DISCOVERED_GLOBAL_FILES = ["AGENTS.md"];

export interface WorkspaceConfigOptions {
	/** Makes Kilo load a directory's config again; kilo.core's `disposeInstance` by default. */
	readonly reloadDirectory?: (directory: string) => Promise<void>;
	readonly createId?: () => string;
	readonly now?: () => number;
	/** The Kilo CLI's global config directory; defaults to `$XDG_CONFIG_HOME/kilo` or `~/.config/kilo`. */
	readonly globalConfigDir?: string;
}

const defaultGlobalConfigDir = () =>
	path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"), "kilo");

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * Reads a workspace's own kilo.json on request (nothing is cached: the file
 * belongs to the user and changes outside the app). Its settings are reported
 * as differences from the app because project config overrides global config
 * in the Kilo CLI. Edits are serialized by folder so overlapping saves from
 * different settings pages or windows don't overwrite each other.
 * Instruction files are listed the way the CLI reads them: files found by
 * name, then `instructions` entries, workspace before global.
 */
export function activateWorkspaceConfig(
	sdk: PluginSdk,
	options: WorkspaceConfigOptions = {},
): void {
	const globalDir = options.globalConfigDir ?? defaultGlobalConfigDir();
	const primaryFolder = (workspaceId: string) => {
		const workspace = sdk.domainObjects
			.get(Workspaces)
			?.getState()
			.workspaces.find((candidate) => candidate.id === workspaceId);
		if (!workspace) throw new KernelError("NOT_FOUND", "Workspace not found.");
		const primary = workspace.folders.find((folder) => folder.isPrimary) ?? workspace.folders[0];
		if (!primary) throw new KernelError("VALIDATION", "This workspace has no folders.");
		return primary.path;
	};
	/** A workspace's primary folder, or the global config directory for Global Defaults (`null`). */
	const folderOf = (scope: string | null) => (scope === null ? globalDir : primaryFolder(scope));
	const workspaceFolders = () =>
		(sdk.domainObjects.get(Workspaces)?.getState().workspaces ?? []).flatMap((workspace) => {
			const primary = workspace.folders.find((folder) => folder.isPrimary) ?? workspace.folders[0];
			return primary ? [{ workspaceId: workspace.id, folder: primary.path }] : [];
		});
	// Kilo reads config only when it loads a directory, so a change is picked up by reloading:
	// the workspace's folder, or every workspace's for Global Defaults.
	const reloadDirectory =
		options.reloadDirectory ??
		(async (directory: string) => {
			await sdk.domainObjects.get(KiloServer)?.methods.disposeInstance({ directory });
		});
	const reload = async (scope: string | null) => {
		const folders =
			scope === null ? workspaceFolders().map((entry) => entry.folder) : [primaryFolder(scope)];
		await Promise.all(
			folders.map((folder) =>
				reloadDirectory(folder).catch((error: unknown) =>
					sdk.logger.warn("Could not reload Kilo's config", error),
				),
			),
		);
	};
	const listFiles = async (scope: string | null) => ({
		files: [
			...(scope === null
				? []
				: await instructionFilesIn(primaryFolder(scope), "workspace", DISCOVERED_WORKSPACE_FILES)),
			...(await instructionFilesIn(globalDir, "global", DISCOVERED_GLOBAL_FILES)),
		],
	});

	const readRules = async (scope: string | null): Promise<PermissionRules> => {
		const global = permissionRulesIn((await readConfig(globalDir)).permission);
		if (scope === null) return { workspace: global, global: [] };
		const workspace = await readConfig(primaryFolder(scope));
		return { workspace: permissionRulesIn(workspace.permission), global };
	};
	const scopedModels = async (scope: string | null): Promise<WorkspaceModels> => {
		const models = await readModels(folderOf(scope), globalDir);
		if (scope !== null) return models;
		return {
			workspace: models.global,
			global: { model: null, smallModel: null, effort: null },
			defaultAgent: models.defaultAgent,
		};
	};
	const readDefaultAgent = async (scope: string | null) => {
		const global = stringAt((await readConfig(globalDir)).default_agent);
		if (scope === null) return { own: global, inherited: null };
		return {
			own: stringAt((await readConfig(primaryFolder(scope))).default_agent),
			inherited: global,
		};
	};
	const readMemorySettings = async (scope: string | null): Promise<MemorySettings> => {
		const global = memoryValues(await readConfig(globalDir));
		if (scope === null)
			return { own: global, inherited: { memoryModel: null, commitPrompt: null } };
		return { own: memoryValues(await readConfig(primaryFolder(scope))), inherited: global };
	};
	const setRule = async (
		workspaceId: string | null,
		tool: string,
		pattern: string,
		action: "allow" | "ask" | "deny" | undefined,
	) => {
		await editConfig(folderOf(workspaceId), (config) => {
			const permission = isRecord(config.permission)
				? config.permission
				: typeof config.permission === "string"
					? { "*": config.permission }
					: undefined;
			const next = toolPermissionAfter(permission?.[tool], pattern, action);
			// A whole-config action ("permission": "ask") becomes a `*` entry before adding to it.
			if (typeof config.permission === "string") {
				const rest = { ...permission };
				if (next === undefined) delete rest[tool];
				else rest[tool] = next;
				return [[["permission"], rest]];
			}
			const remaining = Object.keys(permission ?? {}).filter((key) => key !== tool);
			if (next === undefined && remaining.length === 0) return [[["permission"], undefined]];
			return [[["permission", tool], next]];
		});
		await reload(workspaceId);
		return readRules(workspaceId);
	};

	const decisions = permissionDecisionLog(sdk, {
		createId: options.createId ?? randomUUID,
		now: options.now ?? Date.now,
	});
	sdk.domainObjects.provide(WorkspaceConfig, (ctx) => ({
		initialState: {},
		start: () => decisions.follow(ctx, (event) => ctx.emit("permission-logged", event)),
		methods: {
			permissionRules: ({ workspaceId }) => readRules(workspaceId),
			addPermissionRule: ({ workspaceId, rule }) =>
				setRule(workspaceId, rule.tool, rule.pattern, rule.action),
			removePermissionRule: ({ workspaceId, tool, pattern }) =>
				setRule(workspaceId, tool, pattern, undefined),
			permissionLog: ({ workspaceId }) => decisions.entries(workspaceId),
			clearPermissionLog: ({ workspaceId }) => decisions.clear(workspaceId),
			summary: ({ workspaceId }) => summarize(primaryFolder(workspaceId)),
			instructionFiles: ({ workspaceId }) => listFiles(workspaceId),
			addInstructionFiles: async ({ workspaceId, paths }) => {
				const folder = folderOf(workspaceId);
				await editInstructions(folder, (entries) => [
					...new Set([...entries, ...paths.map((file) => entryFor(folder, file))]),
				]);
				await reload(workspaceId);
				return listFiles(workspaceId);
			},
			models: ({ workspaceId }) => scopedModels(workspaceId),
			setModels: async ({ workspaceId, model, smallModel, effort }) => {
				const folder = folderOf(workspaceId);
				const { defaultAgent } = await readModels(folder, globalDir);
				const valueOf = (next: string | null) => (next === null ? undefined : next);
				await editConfig(folder, () => [
					...(model === undefined ? [] : [[["model"], valueOf(model)] as const]),
					...(smallModel === undefined ? [] : [[["small_model"], valueOf(smallModel)] as const]),
					...(effort === undefined
						? []
						: [[["agent", defaultAgent, "variant"], valueOf(effort)] as const]),
				]);
				await reload(workspaceId);
				return scopedModels(workspaceId);
			},
			defaultAgent: ({ workspaceId }) => readDefaultAgent(workspaceId),
			setDefaultAgent: async ({ workspaceId, agent }) => {
				await editConfig(folderOf(workspaceId), () => [
					[["default_agent"], agent === null ? undefined : agent],
				]);
				await reload(workspaceId);
				return readDefaultAgent(workspaceId);
			},
			disabledAgents: async ({ workspaceId }) => {
				const config = await readConfig(primaryFolder(workspaceId));
				const agents = isRecord(config.agent) ? config.agent : {};
				return {
					names: Object.entries(agents)
						.filter(([, agent]) => isRecord(agent) && agent.disable === true)
						.map(([name]) => name),
				};
			},
			memorySettings: ({ workspaceId }) => readMemorySettings(workspaceId),
			setMemorySettings: async ({ workspaceId, memoryModel, commitPrompt }) => {
				const valueOf = (next: string | null) => (next === null ? undefined : next);
				await editConfig(folderOf(workspaceId), (config) => {
					const commit = isRecord(config.commit_message) ? config.commit_message : {};
					const otherCommitKeys = Object.keys(commit).filter((key) => key !== "prompt");
					return [
						...(memoryModel === undefined
							? []
							: [[["memory_model"], valueOf(memoryModel)] as const]),
						...(commitPrompt === undefined
							? []
							: commitPrompt === null && otherCommitKeys.length === 0
								? [[["commit_message"], undefined] as const]
								: [[["commit_message", "prompt"], valueOf(commitPrompt)] as const]),
					];
				});
				await reload(workspaceId);
				return readMemorySettings(workspaceId);
			},
			globalOverrides: async () => {
				const global = await readConfig(globalDir);
				const overrides: GlobalOverrides["overrides"] = {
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
				await Promise.all(
					workspaceFolders().map(async ({ workspaceId, folder }) => {
						const config = await readConfig(folder);
						const agent =
							stringAt(config.default_agent) ?? stringAt(global.default_agent) ?? CLI_DEFAULT_AGENT;
						const values = modelValues(config, agent);
						const add = (setting: keyof typeof overrides, value: string | null) =>
							value && overrides[setting].push({ workspaceId, value });
						add("model", values.model);
						add("smallModel", values.smallModel);
						add("effort", values.effort);
						const listed = Array.isArray(config.instructions) ? config.instructions.length : 0;
						add("instructions", listed > 0 ? plural(listed, "file") : null);
						const rules = permissionRulesIn(config.permission).length;
						add("permissions", rules > 0 ? plural(rules, "rule") : null);
						const servers = mcpServersIn(config).length;
						add("mcp", servers > 0 ? plural(servers, "MCP") : null);
						const memory = memoryValues(config);
						add("memoryModel", memory.memoryModel);
						add("commitPrompt", memory.commitPrompt ? "Custom prompt" : null);
						add("defaultAgent", stringAt(config.default_agent));
					}),
				);
				return { overrides };
			},
			mcpServers: async ({ workspaceId }) => ({
				servers: mcpServersIn(await readConfig(primaryFolder(workspaceId))),
			}),
			setMcpEnabled: async ({ workspaceId, name, enabled }) => {
				const folder = primaryFolder(workspaceId);
				await editConfig(folder, (config) => {
					const servers = isRecord(config.mcp) ? config.mcp : {};
					const current = servers[name];
					const defined =
						isRecord(current) && Object.keys(current).some((key) => key !== "enabled");
					if (defined) return [[["mcp", name, "enabled"], enabled]];
					if (!enabled) return [[["mcp", name], { enabled: false }]];
					const others = Object.keys(servers).filter((key) => key !== name);
					return [[others.length > 0 ? ["mcp", name] : ["mcp"], undefined]];
				});
				await reload(workspaceId);
				return { servers: mcpServersIn(await readConfig(folder)) };
			},
			agentDisabledIn: async ({ name }) => {
				const workspaces = sdk.domainObjects.get(Workspaces)?.getState().workspaces ?? [];
				const off = await Promise.all(
					workspaces.map(async (workspace) => {
						const primary =
							workspace.folders.find((folder) => folder.isPrimary) ?? workspace.folders[0];
						if (!primary) return false;
						const config = await readConfig(primary.path);
						const agents = isRecord(config.agent) ? config.agent : {};
						const agent = agents[name];
						return isRecord(agent) && agent.disable === true;
					}),
				);
				return {
					workspaceIds: workspaces
						.filter((_, index) => off[index])
						.map((workspace) => workspace.id),
				};
			},
			setAgentEnabled: async ({ workspaceId, name, enabled }) => {
				await editConfig(primaryFolder(workspaceId), (config) => {
					const agents = isRecord(config.agent) ? config.agent : {};
					const current = isRecord(agents[name]) ? agents[name] : {};
					const rest = Object.keys(current).filter((key) => key !== "disable");
					if (!enabled) return [[["agent", name, "disable"], true]];
					if (rest.length > 0) return [[["agent", name, "disable"], undefined]];
					const others = Object.keys(agents).filter((key) => key !== name);
					return [[others.length > 0 ? ["agent", name] : ["agent"], undefined]];
				});
				await reload(workspaceId);
			},
			removeInstructionFile: async ({ workspaceId, entry }) => {
				const folder = folderOf(workspaceId);
				const target = instructionPath(folder, entry);
				await editInstructions(folder, (entries) =>
					entries.filter((candidate) =>
						target === null ? candidate !== entry : instructionPath(folder, candidate) !== target,
					),
				);
				await reload(workspaceId);
				return listFiles(workspaceId);
			},
		},
	}));
}

/** Inside the folder: relative, as people write kilo.json by hand. Outside: absolute. */
function entryFor(folder: string, file: string): string {
	const relative = path.relative(folder, file);
	return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
		? relative.split(path.sep).join("/")
		: file;
}

const isPattern = (entry: string) => /^[a-z]+:\/\//i.test(entry) || /[*?[\]{}]/.test(entry);

function instructionPath(folder: string, entry: unknown): string | null {
	return typeof entry === "string" && entry && !isPattern(entry)
		? path.resolve(folder, entry.replace(/^~(?=\/)/, homedir()))
		: null;
}

async function exists(file: string): Promise<boolean> {
	try {
		await access(file);
		return true;
	} catch {
		return false;
	}
}

async function instructionFilesIn(
	folder: string,
	scope: InstructionFile["scope"],
	discoveredNames: readonly string[],
): Promise<InstructionFile[]> {
	const display = (file: string) => (scope === "workspace" ? entryFor(folder, file) : file);
	const files: InstructionFile[] = [];
	const discovered = discoveredNames.map((name) => path.join(folder, name));
	const discoveredExists = await Promise.all(discovered.map(exists));
	for (const [index, file] of discovered.entries()) {
		if (discoveredExists[index]) {
			files.push({ entry: display(file), path: file, scope, source: "discovered", exists: true });
		}
	}
	const config = await firstReadable(folder);
	const parsed: unknown = config
		? parse(config.contents, [], { allowTrailingComma: true })
		: undefined;
	const listed: unknown[] =
		isRecord(parsed) && Array.isArray(parsed.instructions) ? parsed.instructions : [];
	const resolved = listed.map((entry) => instructionPath(folder, entry));
	const listedExists = await Promise.all(resolved.map((file) => (file ? exists(file) : false)));
	for (const [index, entry] of listed.entries()) {
		if (typeof entry !== "string" || !entry) continue;
		if (isPattern(entry)) {
			files.push({ entry, path: null, scope, source: "config", exists: null });
			continue;
		}
		const file = resolved[index]!;
		if (files.some((known) => known.path === file)) continue;
		files.push({
			entry: display(file),
			path: file,
			scope,
			source: "config",
			exists: listedExists[index] ?? false,
		});
	}
	return files;
}

type ConfigEdit = readonly [path: readonly (string | number)[], value: unknown];

const pendingEdits = new Map<string, Promise<void>>();

async function editConfig(
	folder: string,
	edits: (config: Record<string, unknown>) => readonly ConfigEdit[],
): Promise<void> {
	const previous = pendingEdits.get(folder) ?? Promise.resolve();
	const current = previous.catch(() => {}).then(() => applyConfigEdits(folder, edits));
	pendingEdits.set(folder, current);
	try {
		await current;
	} finally {
		if (pendingEdits.get(folder) === current) pendingEdits.delete(folder);
	}
}

/**
 * Applies edits to the folder's kilo.json in place (undefined removes a
 * value), creating kilo.json when there is none. Refuses a file it can't
 * parse rather than overwrite it.
 */
async function applyConfigEdits(
	folder: string,
	edits: (config: Record<string, unknown>) => readonly ConfigEdit[],
): Promise<void> {
	const found = await findConfig(folder, "edit");
	const filePath = found?.path ?? path.join(folder, "kilo.json");
	let contents = found?.contents ?? "{}\n";
	const errors: ParseError[] = [];
	const config: unknown = parse(contents, errors, { allowTrailingComma: true });
	if (errors.length > 0 || !isRecord(config)) {
		throw new KernelError(
			"VALIDATION",
			`${path.basename(filePath)} couldn't be read, so it wasn't changed.`,
		);
	}
	for (const [at, value] of edits(config)) {
		contents = applyEdits(
			contents,
			modify(contents, [...at], value, {
				formattingOptions: { insertSpaces: false, tabSize: 1, eol: "\n" },
			}),
		);
	}
	await writeFile(filePath, contents);
}

function editInstructions(folder: string, change: (entries: string[]) => string[]): Promise<void> {
	return editConfig(folder, (config) => {
		const current = Array.isArray(config.instructions)
			? config.instructions.filter((entry): entry is string => typeof entry === "string")
			: [];
		const next = change(current);
		return [[["instructions"], next.length > 0 ? next : undefined]];
	});
}

function mcpServersIn(config: Record<string, unknown>) {
	if (!isRecord(config.mcp)) return [];
	return Object.entries(config.mcp).flatMap(([name, server]) => {
		if (!isRecord(server) || name === "servers" || name === "timeout") return [];
		return [
			{
				name,
				enabled: server.enabled !== false,
				defined: Object.keys(server).some((key) => key !== "enabled"),
			},
		];
	});
}

function memoryValues(config: Record<string, unknown>) {
	const commit = isRecord(config.commit_message) ? config.commit_message : {};
	return { memoryModel: stringAt(config.memory_model), commitPrompt: stringAt(commit.prompt) };
}

async function readConfig(folder: string): Promise<Record<string, unknown>> {
	const found = await firstReadable(folder);
	const parsed: unknown = found
		? parse(found.contents, [], { allowTrailingComma: true })
		: undefined;
	return isRecord(parsed) ? parsed : {};
}

const stringAt = (value: unknown) => (typeof value === "string" && value ? value : null);

function modelValues(config: Record<string, unknown>, agent: string) {
	const agents = isRecord(config.agent) ? config.agent : {};
	const agentConfig = isRecord(agents[agent]) ? agents[agent] : {};
	return {
		model: stringAt(config.model),
		smallModel: stringAt(config.small_model),
		effort: stringAt(agentConfig.variant),
	};
}

/** The CLI's own default agent, when neither kilo.json names one. */
const CLI_DEFAULT_AGENT = "code";

async function readModels(folder: string, globalDir: string): Promise<WorkspaceModels> {
	const [workspace, global] = await Promise.all([readConfig(folder), readConfig(globalDir)]);
	const defaultAgent =
		stringAt(workspace.default_agent) ?? stringAt(global.default_agent) ?? CLI_DEFAULT_AGENT;
	return {
		workspace: modelValues(workspace, defaultAgent),
		global: modelValues(global, defaultAgent),
		defaultAgent,
	};
}

async function summarize(primaryFolder: string): Promise<WorkspaceConfigSummary> {
	const found = await firstReadable(primaryFolder);
	if (!found) return { file: null, overrides: [] };
	const file = {
		path: found.path,
		displayPath: path.join(path.basename(primaryFolder), path.relative(primaryFolder, found.path)),
		tracked: await isTracked(primaryFolder, found.path),
	};
	const errors: ParseError[] = [];
	const config: unknown = parse(found.contents, errors, { allowTrailingComma: true });
	if (errors.length > 0 || !isRecord(config)) {
		const reason = errors[0] ? printParseErrorCode(errors[0].error) : "not an object";
		return { file, overrides: [], error: `${file.displayPath} couldn't be read (${reason}).` };
	}
	return { file, overrides: overridesIn(config) };
}

async function firstReadable(folder: string) {
	await pendingEdits.get(folder)?.catch(() => {});
	return findConfig(folder, "read");
}

async function findConfig(folder: string, mode: "read" | "edit") {
	for (const candidate of CONFIG_CANDIDATES) {
		const filePath = path.join(folder, candidate);
		try {
			return { path: filePath, contents: await readFile(filePath, "utf8") };
		} catch (error) {
			if (mode === "edit" && (error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw new KernelError(
					"UNAVAILABLE",
					`${candidate} couldn't be read, so no settings were changed.`,
				);
			}
		}
	}
	return null;
}

async function isTracked(folder: string, filePath: string): Promise<boolean> {
	try {
		await run("git", ["ls-files", "--error-unmatch", "--", filePath], {
			cwd: folder,
			timeout: 2_000,
		});
		return true;
	} catch {
		return false;
	}
}

function overridesIn(config: Record<string, unknown>): WorkspaceConfigOverride[] {
	const overrides: WorkspaceConfigOverride[] = [];
	const text = (key: string, setting: string, page: WorkspaceConfigOverride["page"]) => {
		const value = config[key];
		if (typeof value === "string" && value) overrides.push({ setting, page, value });
	};
	text("model", "Default model", "models");
	text("small_model", "Small model", "models");
	text("default_agent", "Default agent", "agents");

	if (isRecord(config.agent) && Object.keys(config.agent).length > 0) {
		const count = Object.keys(config.agent).length;
		overrides.push({ setting: "Agents", page: "agents", value: plural(count, "agent") });
	}
	if (typeof config.permission === "string") {
		overrides.push({ setting: "Permission rules", page: "permissions", value: config.permission });
	} else if (isRecord(config.permission) && Object.keys(config.permission).length > 0) {
		const count = Object.keys(config.permission).length;
		overrides.push({
			setting: "Permission rules",
			page: "permissions",
			value: plural(count, "rule"),
		});
	}
	if (Array.isArray(config.instructions) && config.instructions.length > 0) {
		const count = config.instructions.length;
		overrides.push({ setting: "Instruction files", page: "memory", value: plural(count, "file") });
	}
	if (isRecord(config.mcp)) {
		for (const [name, server] of Object.entries(config.mcp)) {
			const off = isRecord(server) && server.enabled === false;
			overrides.push({
				setting: `${name} MCP`,
				page: "tools",
				value: off ? "Off in this workspace" : "Added in this workspace",
			});
		}
	}
	return overrides;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
