import os from "node:os";
import path from "node:path";

/**
 * Mirrors the Kilo CLI's `Global.Path.config`, which uses `xdg-basedir` on
 * every platform (Windows included, not `%APPDATA%`). `||` because
 * xdg-basedir treats an empty `XDG_CONFIG_HOME` as unset.
 */
export function resolveUserConfigDirectory(
	env: NodeJS.ProcessEnv = process.env,
	homeDirectory: string = os.homedir(),
): string {
	return path.join(env.XDG_CONFIG_HOME || path.join(homeDirectory, ".config"), "kilo");
}
