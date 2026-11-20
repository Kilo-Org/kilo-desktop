import { stat } from "node:fs/promises";
import path from "node:path";

import { KernelError, KernelOs, type PluginSdk } from "@kilo-desktop/kernel";

import type { Workspace } from "../../contracts/model";
import { authorizePath } from "./authorize";

/**
 * Hands a path inside a workspace folder to the host's file manager reveal
 * (Electron's `shell.showItemInFolder`, which picks Finder, File Explorer or
 * the freedesktop file manager). Containment is judged on the resolved path,
 * but the lexical path is revealed so a symlink shows as itself.
 */
export async function revealInFileManager(
	sdk: PluginSdk,
	workspaces: readonly Workspace[],
	target: string,
): Promise<{ revealed: true }> {
	const { allowed } = await authorizePath(workspaces, target, "inside");
	if (!allowed) throw new KernelError("VALIDATION", "That file isn't in a workspace folder.");
	const lexical = path.resolve(target);
	try {
		await stat(lexical);
	} catch {
		throw new KernelError("NOT_FOUND", "File not found.");
	}
	const os = sdk.domainObjects.get(KernelOs);
	if (!os) throw new KernelError("UNAVAILABLE", "Revealing files is unavailable.");
	await os.methods.showItemInFolder({ path: lexical });
	return { revealed: true };
}
