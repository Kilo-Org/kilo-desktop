import { spawnSync } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";

import which from "which";

const MACOS_GIT_SHIM_PATH = "/usr/bin/git";

/**
 * Config overrides prepended to every background git probe. Disables path
 * quoting so non-ASCII names parse verbatim, and disables `core.fsmonitor` so
 * index-reading probes never spawn long-lived `git fsmonitor--daemon` processes
 * across worktrees (matching `@kilo-desktop/git-client`).
 */
export const GIT_PROBE_CONFIG_ARGS = [
	"-c",
	"core.quotePath=false",
	"-c",
	"core.fsmonitor=false",
] as const;

export function gitProbeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	return {
		...env,
		GIT_TERMINAL_PROMPT: "0",
		TERM: "dumb",
	};
}

let cachedEnvKey: string | undefined;
let cachedGitBinary: string | null | undefined;

function resolveLocalGitBinary(localGitDir: string): string {
	const gitDir = path.resolve(localGitDir);
	return process.platform === "win32"
		? path.join(gitDir, "cmd", "git.exe")
		: path.join(gitDir, "bin", "git");
}

/**
 * Resolves the `git` executable (matching `@kilo-desktop/git-client`'s
 * `LOCAL_GIT_DIRECTORY` then `PATH` precedence), rejecting macOS's
 * `/usr/bin/git` CLT shim when Xcode Command Line Tools are not installed so
 * background file probes never trigger the OS install popup.
 */
export async function resolveGitBinary(
	env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
	const localGitDir = env["LOCAL_GIT_DIRECTORY"];
	const pathEnv = env["PATH"];
	const envKey = `${localGitDir ?? ""}\0${pathEnv ?? ""}`;
	const useCache = env === process.env;
	if (useCache && cachedGitBinary !== undefined && cachedEnvKey === envKey) {
		return cachedGitBinary;
	}

	let resolved: string | null;
	if (localGitDir !== undefined && localGitDir.length > 0) {
		resolved = resolveLocalGitBinary(localGitDir);
	} else {
		const location = await which("git", {
			nothrow: true,
			...(pathEnv !== undefined ? { path: pathEnv } : {}),
		});
		if (
			!location ||
			(process.platform === "darwin" &&
				location === MACOS_GIT_SHIM_PATH &&
				spawnSync("xcode-select", ["-p"], { stdio: "ignore" }).status === 2)
		) {
			resolved = null;
		} else {
			resolved = location;
		}
	}

	if (useCache) {
		cachedEnvKey = envKey;
		cachedGitBinary = resolved;
	}
	return resolved;
}

/** True when `canonicalRoot` is a git worktree root (`.git` dir or linked-worktree pointer file). */
export async function hasGitRoot(canonicalRoot: string): Promise<boolean> {
	try {
		await stat(path.join(canonicalRoot, ".git"));
		return true;
	} catch {
		return false;
	}
}
