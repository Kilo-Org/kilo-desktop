/**
 * Inspects a notebook's workspace for Python environment intent and manages
 * linking `environment.yml` to a Kilo-managed named conda environment on demand.
 *
 * Precedence rules (matching `runtimed` under `CondaFirst`):
 * - Walk up from the workspace directory to `.git`, stopping before `$HOME`.
 * - At each directory level, `environment.yml` / `environment.yaml` wins over
 *   non-conda markers (`pyproject.toml`, `pixi.toml`, `uv.lock`, `.venv`,
 *   `requirements.txt`, `Pipfile`). Coexisting non-conda markers are reported in
 *   `alternatives` so the UI can tell the person which environment is used.
 * - If no conda file exists anywhere in the walk, any non-conda marker means the
 *   person explicitly chose something else; KD steps aside and lets nteract
 *   handle it.
 * - If nothing exists, Conda is the default, created strictly on demand when
 *   requested by the user or agent — never eagerly for arbitrary workspaces.
 */
import { constants } from "node:fs";
import { access, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { NotebookEnvironmentPreparation, NotebookSettings } from "../../contracts";

export const CONDA_PROJECT_FILES = ["environment.yml", "environment.yaml"] as const;
export const NON_CONDA_PROJECT_FILES = [
	"pyproject.toml",
	"pixi.toml",
	"uv.lock",
	".venv/pyvenv.cfg",
	"requirements.txt",
	"Pipfile",
] as const;

export const ENVIRONMENT_FILE_NAME = "environment.yml";

export interface ParsedEnvironmentYml {
	readonly name?: string;
	readonly prefix?: string;
	readonly channels: readonly string[];
	readonly dependencies: readonly string[];
}

export type WorkspaceEnvironmentInspection =
	| {
			readonly kind: "conda";
			readonly ymlPath: string;
			readonly parsed: ParsedEnvironmentYml;
			readonly alternatives: readonly string[];
	  }
	| {
			readonly kind: "non-conda";
			readonly path: string;
			readonly alternatives: readonly string[];
	  }
	| {
			readonly kind: "none";
			readonly directory: string;
			readonly suggestedEnvName: string;
	  }
	| {
			readonly kind: "invalid";
			readonly reason: string;
	  };

async function exists(target: string): Promise<boolean> {
	try {
		await access(target, constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

function unquoteYamlScalar(value: string): string {
	const trimmed = value.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed.replace(/\s+#.*$/, "").trim();
}

export function parseEnvironmentYml(content: string, ymlDir: string): ParsedEnvironmentYml {
	let name: string | undefined;
	let prefix: string | undefined;
	const channels: string[] = [];
	const dependencies: string[] = [];
	let section: "channels" | "dependencies" | "pip" | null = null;

	for (const rawLine of content.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;

		const indent = rawLine.length - rawLine.trimStart().length;
		if (indent === 0) {
			section = null;
			const colon = trimmed.indexOf(":");
			if (colon <= 0) continue;
			const key = trimmed.slice(0, colon).trim();
			const rest = trimmed.slice(colon + 1).trim();
			if (key === "name" && rest) {
				name = unquoteYamlScalar(rest);
			} else if (key === "prefix" && rest) {
				const rawPrefix = unquoteYamlScalar(rest);
				if (rawPrefix) {
					prefix = path.isAbsolute(rawPrefix) ? rawPrefix : path.resolve(ymlDir, rawPrefix);
				}
			} else if (key === "channels") {
				section = "channels";
			} else if (key === "dependencies") {
				section = "dependencies";
			}
			continue;
		}

		if (trimmed.startsWith("- ")) {
			const item = unquoteYamlScalar(trimmed.slice(2));
			if (!item) continue;
			if (section === "channels") {
				channels.push(item);
			} else if (section === "dependencies") {
				if (item === "pip:" || item.startsWith("pip:")) {
					section = "pip";
				} else {
					dependencies.push(item);
				}
			}
		} else if (section === "dependencies" && trimmed === "pip:") {
			section = "pip";
		}
	}

	return {
		...(name ? { name } : {}),
		...(prefix ? { prefix } : {}),
		channels,
		dependencies,
	};
}

function alternativeLabel(marker: string): string {
	return marker === ".venv/pyvenv.cfg" ? ".venv" : marker;
}

/**
 * Finds the winning project file under Conda-first precedence, plus any
 * coexisting non-conda markers in the same walk.
 */
export async function findProjectFile(
	directory: string,
	homeDirectory: string = os.homedir(),
): Promise<string | undefined> {
	const inspected = await inspectWorkspaceEnvironment(directory, homeDirectory);
	if (inspected.kind === "conda") return inspected.ymlPath;
	if (inspected.kind === "non-conda") return inspected.path;
	return undefined;
}

export async function inspectWorkspaceEnvironment(
	workingDirectory: string,
	homeDirectory: string = os.homedir(),
): Promise<WorkspaceEnvironmentInspection> {
	if (!path.isAbsolute(workingDirectory)) {
		return { kind: "invalid", reason: "The workspace directory must be absolute." };
	}
	// react-doctor-disable-next-line react-doctor/path-traversal-risk
	const directory = path.resolve(workingDirectory);
	try {
		if (!(await stat(directory)).isDirectory()) {
			return { kind: "invalid", reason: "The workspace path is not a directory." };
		}
	} catch {
		return { kind: "invalid", reason: "The workspace directory does not exist." };
	}

	const home = path.resolve(homeDirectory);
	let current = directory;
	let firstNonCondaPath: string | undefined;
	const nonCondaLabels = new Set<string>();

	for (;;) {
		if (current === home) break;

		const [condaMatches, nonCondaMatches, hasGit] = await Promise.all([
			Promise.all(
				CONDA_PROJECT_FILES.map(async (fileName) => {
					const candidate = path.join(current, fileName);
					return (await exists(candidate)) ? candidate : undefined;
				}),
			),
			Promise.all(
				NON_CONDA_PROJECT_FILES.map(async (marker) => {
					const candidate = path.join(current, marker);
					return (await exists(candidate))
						? { candidate, label: alternativeLabel(marker) }
						: undefined;
				}),
			),
			exists(path.join(current, ".git")),
		]);

		const condaPath = condaMatches.find((match): match is string => match !== undefined);
		for (const match of nonCondaMatches) {
			if (!match) continue;
			firstNonCondaPath ??= match.candidate;
			nonCondaLabels.add(match.label);
		}

		if (condaPath) {
			let parsed: ParsedEnvironmentYml = { channels: [], dependencies: [] };
			try {
				const raw = await readFile(condaPath, "utf8");
				parsed = parseEnvironmentYml(raw, path.dirname(condaPath));
			} catch {
				// Keep empty parsed info if file could not be read; bridge/caller handles validation.
			}
			return {
				kind: "conda",
				ymlPath: condaPath,
				parsed,
				alternatives: [...nonCondaLabels],
			};
		}

		if (hasGit) break;
		const parent = path.dirname(current);
		if (parent === current) break;
		current = parent;
	}

	if (firstNonCondaPath) {
		return {
			kind: "non-conda",
			path: firstNonCondaPath,
			alternatives: [...nonCondaLabels],
		};
	}

	return {
		kind: "none",
		directory,
		suggestedEnvName: suggestWorkspaceEnvName(directory),
	};
}

/** Derives a valid, readable conda environment name from a workspace directory. */
export function suggestWorkspaceEnvName(directory: string): string {
	const raw = path.basename(path.resolve(directory)).toLowerCase();
	const sanitized = raw
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[^a-z0-9]+/, "")
		.replace(/-+$/, "");
	return sanitized.length > 0 ? sanitized.slice(0, 64) : "kilo-notebook";
}

export function pickUniqueEnvName(base: string, existingNames: ReadonlySet<string>): string {
	if (!existingNames.has(base)) return base;
	for (let index = 2; index < 10_000; index++) {
		const candidate = `${base}-${index}`;
		if (!existingNames.has(candidate)) return candidate;
	}
	return `${base}-${Date.now()}`;
}

export function workspaceEnvironmentFileContents(options: {
	readonly envName: string;
	readonly channels?: readonly string[];
	readonly packages?: readonly string[];
}): string {
	const channels = options.channels && options.channels.length > 0 ? options.channels : [];
	const packages =
		options.packages && options.packages.length > 0 ? options.packages : ["ipykernel"];
	const lines = [
		"# Conda environment for notebooks in this workspace (managed by Kilo Desktop).",
		`name: ${options.envName}`,
	];
	if (channels.length > 0) {
		lines.push("channels:");
		for (const channel of channels) lines.push(`  - ${channel}`);
	}
	lines.push("dependencies:");
	for (const pkg of packages) lines.push(`  - ${pkg}`);
	lines.push("");
	return lines.join("\n");
}

/** Writes `<directory>/environment.yml` pointing to a named conda env if no file exists yet. */
export async function linkWorkspaceEnvironmentFile(options: {
	readonly directory: string;
	readonly envName: string;
	readonly channels?: readonly string[];
	readonly packages?: readonly string[];
}): Promise<{ readonly path: string; readonly created: boolean }> {
	const target = path.join(options.directory, ENVIRONMENT_FILE_NAME);
	if (await exists(target)) return { path: target, created: false };
	const yamlPath = path.join(options.directory, "environment.yaml");
	if (await exists(yamlPath)) return { path: yamlPath, created: false };
	try {
		await writeFile(target, workspaceEnvironmentFileContents(options), { flag: "wx" });
		return { path: target, created: true };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			return { path: target, created: false };
		}
		throw error;
	}
}

export interface NotebookPreparationState {
	isPrepared(notebookId: string): boolean;
	markPrepared(notebookId: string): void;
}

export interface PrepareEnvironmentRequest {
	readonly notebookId: string;
	readonly workingDirectory: string;
}

export interface WorkspaceEnvironmentOptions {
	readonly settings: () => Pick<NotebookSettings, "autoCreateEnvironmentFile">;
	readonly state: NotebookPreparationState;
	readonly homeDirectory?: string;
}

export class WorkspaceEnvironment {
	readonly #options: WorkspaceEnvironmentOptions;

	constructor(options: WorkspaceEnvironmentOptions) {
		this.#options = options;
	}

	async prepare(request: PrepareEnvironmentRequest): Promise<NotebookEnvironmentPreparation> {
		const { state } = this.#options;
		const inspected = await inspectWorkspaceEnvironment(
			request.workingDirectory,
			this.#options.homeDirectory,
		);
		if (inspected.kind === "invalid") {
			return { outcome: "failed", reason: inspected.reason };
		}
		state.markPrepared(request.notebookId);
		if (inspected.kind === "conda") {
			return { outcome: "existing", path: inspected.ymlPath };
		}
		if (inspected.kind === "non-conda") {
			return { outcome: "uv", path: inspected.path };
		}
		return { outcome: "skipped" };
	}
}
