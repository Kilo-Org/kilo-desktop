import { stat } from "node:fs/promises";
import path from "node:path";

import { KernelError, type DomainObjectAccess } from "@kilo-desktop/kernel";

import { Workspaces } from "../../contracts/model";
import { isPathWithin } from "./authorize";

/**
 * The absolute path of a file in a folder; null when there is no such file.
 * Throws when it is outside the folder once symlinks are resolved. Being in a
 * workspace folder isn't enough: a symlink may lead into another workspace,
 * or from a worktree back into the checkout it was made from.
 */
export async function fileInFolder(
	domainObjects: DomainObjectAccess,
	folder: string,
	relativePath: string,
): Promise<string | null> {
	const file = path.join(folder, ...relativePath.split("/"));
	/** The path with symlinks resolved, when it is in a workspace folder. */
	const authorized = async (target: string) => {
		const result = await domainObjects
			.get(Workspaces)
			?.methods.authorize({ path: target, rule: "inside" });
		return result?.allowed ? result.path : undefined;
	};
	const [target, root] = await Promise.all([authorized(file), authorized(folder)]);
	if (!target || !root || !isPathWithin(target, root)) {
		throw new KernelError("VALIDATION", `"${file}" is outside the folder "${folder}".`);
	}
	const isFile = await stat(file).then(
		(stats) => stats.isFile(),
		() => false,
	);
	return isFile ? file : null;
}
