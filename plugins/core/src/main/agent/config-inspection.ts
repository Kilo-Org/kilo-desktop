import { open, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";

import {
	Tool,
	toolWireName,
	type ConfigDirLayer,
	type ConfigFileLayer,
	type ConfigInspectionSnapshot,
	type DesktopToolInfo,
	type InlineConfigLayer,
	type InspectConfigInput,
	type InspectedAgent,
	type InspectedAgentsLayer,
	type LiveConfigLayer,
	type PermissionRule,
	type ServerStatus,
	type SessionPermissionLayer,
} from "../../contracts";
import { redactConfigObject } from "./config-redaction";
import type { ConversationsService } from "./conversations";
import { GLOBAL_CONFIG_LOAD_ORDER, resolveGlobalConfigFile } from "./global-config-file";
import type { KiloConfigManager } from "./KiloConfigManager";

/** Hard byte cap before reading any config file into main-process memory. */
export const MAX_CONFIG_FILE_BYTES = 1024 * 1024;

/** Top-level root config files checked per directory from git root down to the workspace folder. */
const PROJECT_ROOT_LEVEL_FILES: readonly (readonly string[])[] = [
	["opencode.json"],
	["opencode.jsonc"],
	["kilo.json"],
	["kilo.jsonc"],
];

/** Dot-directory config files checked per directory from git root down to the workspace folder. */
const PROJECT_DOTDIR_FILES: readonly (readonly string[])[] = [
	[".opencode", "opencode.json"],
	[".opencode", "opencode.jsonc"],
	[".kilo", "opencode.json"],
	[".kilo", "opencode.jsonc"],
	[".kilo", "kilo.json"],
	[".kilo", "kilo.jsonc"],
];

/** Single-directory project config load order (lowest → highest). */
const PROJECT_CONFIG_LOAD_ORDER: readonly (readonly string[])[] = [
	...PROJECT_ROOT_LEVEL_FILES,
	...PROJECT_DOTDIR_FILES,
];

/** Top-level array keys that Kilo CLI concatenates and deduplicates across config files. */
const CONCAT_ARRAY_KEYS = new Set(["plugin", "instructions"]);

async function isFile(filePath: string): Promise<boolean> {
	try {
		return (await stat(filePath)).isFile();
	} catch {
		return false;
	}
}

async function pathExists(targetPath: string): Promise<boolean> {
	try {
		await stat(targetPath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Walks upward from `directory` to find the nearest enclosing `.git` root (file or
 * directory, covering regular repos and worktrees), stopping before the user's home
 * directory or filesystem root so dotfiles repos (`~/.git`) are never treated as an
 * enclosing workspace root. Returns directories in ascending `[gitRoot, ..., directory]`
 * order, or `[directory]` if not inside a git repository.
 */
async function resolveProjectSearchDirs(
	directory: string,
	homeDir = os.homedir(),
): Promise<readonly string[]> {
	const resolvedStart = path.resolve(directory);
	const resolvedHome = path.resolve(homeDir);
	const leafToRoot: string[] = [];
	let current = resolvedStart;
	for (;;) {
		// Never walk into $HOME or filesystem root as an enclosing ancestor repo
		if (
			current !== resolvedStart &&
			(current === resolvedHome || path.dirname(current) === current)
		) {
			return [resolvedStart];
		}
		leafToRoot.push(current);
		if (await pathExists(path.join(current, ".git"))) {
			return leafToRoot.reverse();
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return [resolvedStart];
		}
		current = parent;
	}
}

function isContainedInRoot(canonicalRoot: string, canonicalTarget: string): boolean {
	const rel = path.relative(canonicalRoot, canonicalTarget);
	return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolves a workspace directory's highest-precedence project Kilo config file
 * without following symlinks that escape `directory`.
 */
export async function resolveProjectConfigFile(
	directory: string,
): Promise<{ readonly path: string; readonly exists: boolean; readonly escapedSymlink?: string }> {
	let canonicalRoot: string;
	try {
		canonicalRoot = await realpath(directory);
	} catch {
		return { path: path.join(directory, ".kilo", "kilo.json"), exists: false };
	}

	for (let i = PROJECT_CONFIG_LOAD_ORDER.length - 1; i >= 0; i -= 1) {
		const segments = PROJECT_CONFIG_LOAD_ORDER[i]!;
		const candidate = path.join(directory, ...segments);
		let candidateReal: string;
		try {
			candidateReal = await realpath(candidate);
		} catch {
			continue;
		}
		if (!isContainedInRoot(canonicalRoot, candidateReal)) {
			return {
				path: candidate,
				exists: true,
				escapedSymlink: "Config file resolves outside the workspace root.",
			};
		}
		if (await isFile(candidateReal)) return { path: candidate, exists: true };
	}
	return { path: path.join(directory, ".kilo", "kilo.json"), exists: false };
}

/**
 * Resolves every coexisting project config file inside `directory` in ascending
 * Kilo load order, refusing any symlink that resolves outside `directory`.
 */
async function resolveProjectConfigFiles(directory: string): Promise<
	| { readonly kind: "absent"; readonly fallbackPath: string }
	| { readonly kind: "escaped"; readonly path: string; readonly reason: string }
	| {
			readonly kind: "found";
			readonly files: readonly { readonly path: string; readonly realPath: string }[];
	  }
> {
	const searchDirs = await resolveProjectSearchDirs(directory);
	let canonicalEntries: readonly (readonly [string, string])[];
	try {
		canonicalEntries = await Promise.all(
			searchDirs.map(async (dir) => [dir, await realpath(dir)] as const),
		);
	} catch {
		return { kind: "absent", fallbackPath: path.join(directory, ".kilo", "kilo.json") };
	}
	const canonicalDirByPath = new Map(canonicalEntries);

	const candidates: Array<{ readonly dir: string; readonly candidate: string }> = [];
	for (const dir of searchDirs) {
		for (const segments of PROJECT_ROOT_LEVEL_FILES) {
			candidates.push({ dir, candidate: path.join(dir, ...segments) });
		}
	}
	for (const dir of searchDirs) {
		for (const segments of PROJECT_DOTDIR_FILES) {
			candidates.push({ dir, candidate: path.join(dir, ...segments) });
		}
	}

	const files: { readonly path: string; readonly realPath: string }[] = [];
	for (const { dir, candidate } of candidates) {
		let candidateReal: string;
		try {
			candidateReal = await realpath(candidate);
		} catch {
			continue;
		}
		// Enforce symlink containment within each candidate's own directory so a symlink
		// in a nested workspace folder cannot escape into sibling folders or parent dirs.
		const dirReal = canonicalDirByPath.get(dir)!;
		if (!isContainedInRoot(dirReal, candidateReal)) {
			return {
				kind: "escaped",
				path: candidate,
				reason: "Config file resolves outside the workspace root.",
			};
		}
		if (await isFile(candidateReal)) {
			files.push({ path: candidate, realPath: candidateReal });
		}
	}

	if (files.length === 0) {
		return { kind: "absent", fallbackPath: path.join(directory, ".kilo", "kilo.json") };
	}
	return { kind: "found", files };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function mergeConfigObjects(
	base: Record<string, unknown>,
	override: Record<string, unknown>,
	isRoot = true,
): Record<string, unknown> {
	const result: Record<string, unknown> = { ...base };
	for (const [key, nextVal] of Object.entries(override)) {
		const prevVal = result[key];
		if (isPlainRecord(prevVal) && isPlainRecord(nextVal)) {
			result[key] = mergeConfigObjects(prevVal, nextVal, false);
		} else if (
			isRoot &&
			CONCAT_ARRAY_KEYS.has(key) &&
			Array.isArray(prevVal) &&
			Array.isArray(nextVal)
		) {
			const combined = [...prevVal];
			for (const item of nextVal) {
				if (!combined.some((existing) => existing === item)) {
					combined.push(item);
				}
			}
			result[key] = combined;
		} else {
			result[key] = nextVal;
		}
	}
	return result;
}

function formatRedactedJson(record: Readonly<Record<string, unknown>>): string {
	return JSON.stringify(record, undefined, 2);
}

/**
 * Reads, size-checks (1 MiB cap), and parses a JSONC config file, redacting
 * secrets before anything leaves main. On parse error, never returns raw file
 * text so secrets in malformed files cannot leak.
 */
export async function readRedactedConfigFile(filePath: string): Promise<ConfigFileLayer> {
	let raw: string;
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(filePath, "r");
		const info = await handle.stat();
		if (!info.isFile()) {
			return { path: filePath, exists: false, config: null, rawRedacted: null };
		}
		if (info.size > MAX_CONFIG_FILE_BYTES) {
			return {
				path: filePath,
				exists: true,
				config: null,
				rawRedacted: null,
				parseError: `Config file exceeds ${MAX_CONFIG_FILE_BYTES} byte inspection limit.`,
			};
		}
		raw = await handle.readFile("utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") {
			return { path: filePath, exists: false, config: null, rawRedacted: null };
		}
		return {
			path: filePath,
			exists: true,
			config: null,
			rawRedacted: null,
			parseError: "Could not read configuration file.",
		};
	} finally {
		await handle?.close();
	}

	if (raw.trim() === "") {
		return { path: filePath, exists: true, config: {}, rawRedacted: "{}" };
	}

	const errors: ParseError[] = [];
	const parsed: unknown = parse(raw, errors, { allowTrailingComma: true, disallowComments: false });
	if (errors.length > 0) {
		const detail = errors
			.slice(0, 3)
			.map((error) => `${printParseErrorCode(error.error)}@${error.offset}`)
			.join(", ");
		return {
			path: filePath,
			exists: true,
			config: null,
			rawRedacted: null,
			parseError: `JSONC parse error(s): ${detail}`,
		};
	}
	if (!isPlainRecord(parsed)) {
		return {
			path: filePath,
			exists: true,
			config: null,
			rawRedacted: null,
			parseError: "Top-level value is not a JSON object.",
		};
	}

	const redacted = redactConfigObject(parsed);
	return {
		path: filePath,
		exists: true,
		config: redacted,
		rawRedacted: formatRedactedJson(redacted),
	};
}

async function readUserGlobalConfigLayer(userConfigDirectory: string): Promise<ConfigFileLayer> {
	const existingFiles: string[] = [];
	for (const fileName of GLOBAL_CONFIG_LOAD_ORDER) {
		const candidate = path.join(userConfigDirectory, fileName);
		if (await isFile(candidate)) {
			existingFiles.push(candidate);
		}
	}

	if (existingFiles.length === 0) {
		const fallback = await resolveGlobalConfigFile(userConfigDirectory);
		return {
			path: fallback.path,
			exists: false,
			config: null,
			rawRedacted: null,
		};
	}

	const primaryPath = existingFiles.at(-1)!;
	if (existingFiles.length === 1) {
		return readRedactedConfigFile(primaryPath);
	}

	let merged: Record<string, unknown> = {};
	const errors: string[] = [];
	for (const filePath of existingFiles) {
		const layer = await readRedactedConfigFile(filePath);
		if (layer.parseError) {
			errors.push(`${path.basename(filePath)}: ${layer.parseError}`);
		} else if (layer.config) {
			merged = mergeConfigObjects(merged, layer.config, false);
		}
	}

	if (errors.length === existingFiles.length) {
		return {
			path: primaryPath,
			files: existingFiles,
			exists: true,
			config: null,
			rawRedacted: null,
			parseError: errors.join("; "),
		};
	}

	return {
		path: primaryPath,
		files: existingFiles,
		exists: true,
		config: merged,
		rawRedacted: formatRedactedJson(merged),
		...(errors.length > 0 ? { parseError: errors.join("; ") } : {}),
	};
}

async function readProjectConfigLayer(directory: string): Promise<ConfigFileLayer> {
	const resolved = await resolveProjectConfigFiles(directory);
	if (resolved.kind === "absent") {
		return { path: resolved.fallbackPath, exists: false, config: null, rawRedacted: null };
	}
	if (resolved.kind === "escaped") {
		return {
			path: resolved.path,
			exists: true,
			config: null,
			rawRedacted: null,
			parseError: resolved.reason,
		};
	}

	const primaryPath = resolved.files.at(-1)!.path;
	if (resolved.files.length === 1) {
		const single = await readRedactedConfigFile(resolved.files[0]!.realPath);
		return { ...single, path: primaryPath };
	}

	const allPaths = resolved.files.map((file) => file.path);
	let merged: Record<string, unknown> = {};
	const errors: string[] = [];
	for (const file of resolved.files) {
		const layer = await readRedactedConfigFile(file.realPath);
		if (layer.parseError) {
			errors.push(`${path.basename(file.path)}: ${layer.parseError}`);
		} else if (layer.config) {
			merged = mergeConfigObjects(merged, layer.config, true);
		}
	}

	if (errors.length === resolved.files.length) {
		return {
			path: primaryPath,
			files: allPaths,
			exists: true,
			config: null,
			rawRedacted: null,
			parseError: errors.join("; "),
		};
	}

	return {
		path: primaryPath,
		files: allPaths,
		exists: true,
		config: merged,
		rawRedacted: formatRedactedJson(merged),
		...(errors.length > 0 ? { parseError: errors.join("; ") } : {}),
	};
}

export interface InspectKiloConfigDeps {
	readonly sdk: PluginSdk;
	readonly userConfigDirectory: string;
	readonly kiloConfig: Pick<KiloConfigManager, "readSnapshot">;
	readonly serverStatus: () => ServerStatus;
	readonly isServerRunning: () => boolean;
	readonly readInlineConfig: () => Promise<{
		readonly source: "live" | "preview";
		readonly raw: string;
	}>;
	readonly conversations: Pick<
		ConversationsService,
		"chatSummary" | "chatPermission" | "listAgents" | "getConfig"
	>;
	readonly now?: () => number;
}

function parseRedactedInlineConfig(raw: string, source: "live" | "preview"): InlineConfigLayer {
	try {
		const parsed: unknown = JSON.parse(raw);
		const redacted = isPlainRecord(parsed) ? redactConfigObject(parsed) : {};
		return {
			source,
			config: redacted,
			rawRedacted: formatRedactedJson(redacted),
		};
	} catch {
		return { source, config: {}, rawRedacted: "{}" };
	}
}

async function readConfigDirLayer(
	kiloConfig: Pick<KiloConfigManager, "readSnapshot">,
): Promise<ConfigDirLayer> {
	let snapshot: Awaited<ReturnType<KiloConfigManager["readSnapshot"]>>;
	try {
		snapshot = await kiloConfig.readSnapshot({ maxBytes: MAX_CONFIG_FILE_BYTES });
	} catch {
		return {
			directory: "",
			path: "",
			exists: true,
			config: null,
			rawRedacted: null,
			parseError: "Could not read KILO_CONFIG_DIR configuration file.",
			owners: {},
		};
	}
	if (!snapshot.exists || snapshot.parsed === null) {
		return {
			directory: snapshot.directory,
			path: snapshot.path,
			exists: snapshot.exists,
			config: null,
			rawRedacted: null,
			...(snapshot.parseError ? { parseError: snapshot.parseError } : {}),
			owners: { ...snapshot.owners },
		};
	}
	const redacted = redactConfigObject(snapshot.parsed);
	return {
		directory: snapshot.directory,
		path: snapshot.path,
		exists: true,
		config: redacted,
		rawRedacted: formatRedactedJson(redacted),
		owners: { ...snapshot.owners },
	};
}

async function readLiveConfigLayer(
	directory: string | undefined,
	deps: Pick<InspectKiloConfigDeps, "conversations" | "isServerRunning">,
): Promise<LiveConfigLayer> {
	if (!deps.isServerRunning()) {
		return { status: "server-stopped", config: null, rawRedacted: null };
	}
	try {
		const raw = await deps.conversations.getConfig(directory);
		const redacted = redactConfigObject(raw);
		return {
			status: "loaded",
			config: redacted,
			rawRedacted: formatRedactedJson(redacted),
		};
	} catch (error) {
		return {
			status: "unavailable",
			config: null,
			rawRedacted: null,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function readAgentsLayer(
	directory: string | undefined,
	deps: Pick<InspectKiloConfigDeps, "conversations" | "isServerRunning">,
): Promise<InspectedAgentsLayer> {
	if (!deps.isServerRunning()) {
		return { status: "server-stopped", agents: [] };
	}
	try {
		const agents: readonly InspectedAgent[] = await deps.conversations.listAgents(directory);
		return {
			status: "loaded",
			agents: agents.map((agent) => ({
				...agent,
				permission: agent.permission.map((rule) => ({ ...rule })),
			})),
		};
	} catch (error) {
		return {
			status: "unavailable",
			agents: [],
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function readSessionPermissionLayer(
	chatId: string,
	deps: Pick<InspectKiloConfigDeps, "conversations" | "isServerRunning">,
): Promise<SessionPermissionLayer> {
	const summary = deps.conversations.chatSummary(chatId);
	const title = summary?.title ?? chatId;
	const directory = summary?.directory ?? null;
	if (!deps.isServerRunning()) {
		return {
			chatId,
			title,
			directory,
			status: "server-stopped",
			rules: [],
		};
	}
	try {
		const rules: readonly PermissionRule[] = await deps.conversations.chatPermission(chatId);
		return {
			chatId,
			title,
			directory,
			status: "loaded",
			rules: rules.map((rule) => ({ ...rule })),
		};
	} catch (error) {
		return {
			chatId,
			title,
			directory,
			status: "unavailable",
			rules: [],
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

function listDesktopTools(sdk: PluginSdk): DesktopToolInfo[] {
	return sdk.extensions
		.list(Tool)
		.map((contribution) => ({
			key: contribution.key,
			pluginId: contribution.pluginId,
			wireName: toolWireName(contribution.key),
			title: contribution.metadata.title,
			approval: contribution.metadata.approval,
			readOnly: contribution.metadata.readOnly,
			destructive: contribution.metadata.destructive,
			requiresSignIn: contribution.metadata.requiresSignIn,
		}))
		.sort((a, b) => a.wireName.localeCompare(b.wireName));
}

/**
 * Builds a complete, secret-redacted snapshot of Kilo's layered configuration
 * and permission state for developer inspection.
 */
export async function inspectKiloConfig(
	input: InspectConfigInput,
	deps: InspectKiloConfigDeps,
): Promise<ConfigInspectionSnapshot> {
	const directory = input?.directory;
	if (directory !== undefined && !path.isAbsolute(directory)) {
		throw new KernelError("VALIDATION", "Workspace directory must be an absolute path.");
	}
	const chatId = input?.chatId;

	const [userGlobal, project, configDir, inlineRaw, liveConfig, agents, sessionPermission] =
		await Promise.all([
			readUserGlobalConfigLayer(deps.userConfigDirectory),
			directory ? readProjectConfigLayer(directory) : Promise.resolve(null),
			readConfigDirLayer(deps.kiloConfig),
			deps.readInlineConfig(),
			readLiveConfigLayer(directory, deps),
			readAgentsLayer(directory, deps),
			chatId ? readSessionPermissionLayer(chatId, deps) : Promise.resolve(null),
		]);

	return {
		inspectedAt: (deps.now ?? Date.now)(),
		serverStatus: deps.serverStatus(),
		userGlobal,
		project,
		configDir,
		inlineContent: parseRedactedInlineConfig(inlineRaw.raw, inlineRaw.source),
		liveConfig,
		agents,
		sessionPermission,
		desktopTools: listDesktopTools(deps.sdk),
	};
}
