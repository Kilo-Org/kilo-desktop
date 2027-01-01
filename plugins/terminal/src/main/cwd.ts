import { realpath } from "node:fs/promises";
import { homedir } from "node:os";

import { KernelError, type DomainObjectHandle } from "@kilo-desktop/kernel";
import type { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";

/**
 * Where a terminal may start: the home directory when no folder is asked
 * for, otherwise a workspace's primary folder or one of its managed
 * worktrees, as kilo.work-sessions authorises it. Fails closed when workspaces
 * can't be consulted. An authorised folder that is gone gets one try at
 * `restoreFolder`, and is authorised again as what came back.
 */
export function createTerminalCwdResolver(
	workspaces: () => DomainObjectHandle<typeof Workspaces> | null,
	homeDirectory = homedir(),
	restoreFolder: (cwd: string) => Promise<void> = async () => undefined,
): (cwd?: string) => Promise<string> {
	return async (cwd) => {
		if (cwd === undefined) {
			try {
				return await realpath(homeDirectory);
			} catch {
				throw new KernelError("VALIDATION", "The user home directory does not exist.");
			}
		}
		const handle = workspaces();
		if (!handle) throw new KernelError("UNAVAILABLE", "Workspaces aren't available.");
		const authorize = (path: string) => handle.methods.authorize({ path, rule: "primary" });
		let canonical = await realpath(cwd).catch(() => null);
		let authorization = await authorize(canonical ?? cwd);
		if (canonical === null && authorization.allowed) {
			await restoreFolder(cwd);
			canonical = await realpath(cwd).catch(() => null);
			if (canonical !== null) authorization = await authorize(canonical);
		}
		if (canonical === null) {
			throw new KernelError("VALIDATION", "The terminal workspace does not exist.");
		}
		if (!authorization.allowed) {
			throw new KernelError("VALIDATION", "Terminal cwd is not a registered primary workspace.");
		}
		return authorization.path ?? canonical;
	};
}
