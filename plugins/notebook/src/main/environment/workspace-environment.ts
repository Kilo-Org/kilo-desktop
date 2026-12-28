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
 * - If nothing exists, Conda is the default: the Notebook pane creates the
 *   environment automatically for a notebook created in this session, and only
 *   on an explicit click for a notebook opened from disk. Installing into an
 *   environment that already exists is always an explicit action.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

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

function stringValue(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function stringList(value: unknown): string[] {
	return Array.isArray(value)
		? value.flatMap((entry) => {
				const item = stringValue(entry);
				return item ? [item] : [];
			})
		: [];
}

/**
 * Reads `environment.yml` with a real YAML parser: environment files in the
 * wild use flow sequences, quoting and anchors that a line scanner drops.
 * Non-conda shapes (a missing or malformed document) yield empty fields and
 * the caller falls back to the bridge's own reading of the file.
 */
export function parseEnvironmentYml(content: string, ymlDir: string): ParsedEnvironmentYml {
	let document: unknown;
	try {
		document = parseYaml(content);
	} catch {
		return { channels: [], dependencies: [] };
	}
	const env = document && typeof document === "object" ? (document as Record<string, unknown>) : {};

	const name = stringValue(env["name"]);
	const rawPrefix = stringValue(env["prefix"]);
	const prefix = rawPrefix
		? path.isAbsolute(rawPrefix)
			? rawPrefix
			: path.resolve(ymlDir, rawPrefix)
		: undefined;
	const dependencies = Array.isArray(env["dependencies"])
		? env["dependencies"].flatMap((entry) => {
				const spec = stringValue(entry);
				return spec ? [spec] : [];
			})
		: [];
	return {
		...(name ? { name } : {}),
		...(prefix ? { prefix } : {}),
		channels: stringList(env["channels"]),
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

/**
 * Derives the deterministic Conda environment name for an `environment.yml`
 * that declares neither `name:` nor `prefix:`.
 *
 * Matches `runtimed`'s `project_file::host_managed_env_name` byte-for-byte so
 * `runtimed` locates the built environment by name on the next kernel launch.
 */
export async function hostManagedEnvName(ymlPath: string): Promise<string> {
	let canonical: string;
	try {
		canonical = await realpath(ymlPath);
	} catch {
		canonical = path.resolve(ymlPath);
	}
	const directory = path.basename(path.dirname(canonical)).toLowerCase();
	const slug =
		Array.from(directory)
			.slice(0, 48)
			.map((ch) => ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") ? ch : "-"))
			.join("")
			.replace(/^-+|-+$/g, "") || "notebook";
	const hash = createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 8);
	return `${slug}-${hash}`;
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
	const document: Record<string, unknown> = { name: options.envName };
	if (channels.length > 0) document["channels"] = [...channels];
	document["dependencies"] = [...packages];
	return `# Conda environment for notebooks in this workspace (managed by Kilo Desktop).\n${stringifyYaml(document)}`;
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
