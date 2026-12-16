import { readFile, stat } from "node:fs/promises";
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
	type PermissionRule,
	type ServerStatus,
	type SessionPermissionLayer,
} from "../../contracts";
import { redactConfigObject } from "./config-redaction";
import type { ConversationsService } from "./conversations";
import { resolveGlobalConfigFile } from "./global-config-file";
import type { KiloConfigManager } from "./KiloConfigManager";

/** Mirrors Kilo CLI project config file candidates in highest-first preference order. */
const PROJECT_CONFIG_CANDIDATES = [
	[".kilo", "kilo.jsonc"],
	[".kilo", "kilo.json"],
	["kilo.jsonc"],
	["kilo.json"],
	[".opencode", "opencode.jsonc"],
	[".opencode", "opencode.json"],
	["opencode.jsonc"],
	["opencode.json"],
] as const;

async function isFile(filePath: string): Promise<boolean> {
	try {
		return (await stat(filePath)).isFile();
	} catch {
		return false;
	}
}

/**
 * Resolves a workspace directory's project Kilo config file: the first
 * existing candidate, or `<directory>/.kilo/kilo.json` when none exists yet.
 */
export async function resolveProjectConfigFile(
	directory: string,
): Promise<{ readonly path: string; readonly exists: boolean }> {
	for (const segments of PROJECT_CONFIG_CANDIDATES) {
		const candidate = path.join(directory, ...segments);
		if (await isFile(candidate)) return { path: candidate, exists: true };
	}
	return { path: path.join(directory, ".kilo", "kilo.json"), exists: false };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function formatRedactedJson(record: Readonly<Record<string, unknown>>): string {
	return JSON.stringify(record, undefined, 2);
}

/**
 * Reads and parses a JSONC config file, redacting secrets before anything
 * leaves main. On parse error, never returns raw file text so secrets in
 * malformed files cannot leak.
 */
export async function readRedactedConfigFile(
	filePath: string,
	existsHint?: boolean,
): Promise<ConfigFileLayer> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { path: filePath, exists: false, config: null, rawRedacted: null };
		}
		return {
			path: filePath,
			exists: existsHint ?? true,
			config: null,
			rawRedacted: null,
			parseError: "Could not read configuration file.",
		};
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
	readonly conversations: Pick<ConversationsService, "chatSummary" | "chatPermission">;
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
	const snapshot = await kiloConfig.readSnapshot();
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

	const [userFile, projectFile, configDir, inlineRaw, sessionPermission] = await Promise.all([
		resolveGlobalConfigFile(deps.userConfigDirectory),
		directory ? resolveProjectConfigFile(directory) : Promise.resolve(null),
		readConfigDirLayer(deps.kiloConfig),
		deps.readInlineConfig(),
		chatId ? readSessionPermissionLayer(chatId, deps) : Promise.resolve(null),
	]);

	const [userGlobal, project] = await Promise.all([
		userFile.exists
			? readRedactedConfigFile(userFile.path, true)
			: Promise.resolve<ConfigFileLayer>({
					path: userFile.path,
					exists: false,
					config: null,
					rawRedacted: null,
				}),
		projectFile
			? projectFile.exists
				? readRedactedConfigFile(projectFile.path, true)
				: Promise.resolve<ConfigFileLayer>({
						path: projectFile.path,
						exists: false,
						config: null,
						rawRedacted: null,
					})
			: Promise.resolve(null),
	]);

	return {
		inspectedAt: (deps.now ?? Date.now)(),
		serverStatus: deps.serverStatus(),
		userGlobal,
		project,
		configDir,
		inlineContent: parseRedactedInlineConfig(inlineRaw.raw, inlineRaw.source),
		sessionPermission,
		desktopTools: listDesktopTools(deps.sdk),
	};
}
