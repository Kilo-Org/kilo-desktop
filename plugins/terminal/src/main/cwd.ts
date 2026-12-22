import { realpath } from "node:fs/promises";
import { homedir } from "node:os";

import { KernelError, type DomainObjectHandle, type KernelLogger } from "@kilo-desktop/kernel";
import type { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";

import type { TerminalCwdFallback, TerminalCwdFallbackReason } from "../contracts/session.js";

export interface TerminalCwdResolution {
	readonly cwd: string;
	readonly fallback?: TerminalCwdFallback;
}

/**
 * Where a terminal may start: the home directory when no folder is asked
 * for, otherwise a workspace's primary folder or one of its managed
 * worktrees, as kilo.work-sessions authorises it. Fails closed when workspaces
 * can't be consulted, unless a no-workspace session asked to fall back home.
 */
export function createTerminalCwdResolver(
	workspaces: () => DomainObjectHandle<typeof Workspaces> | null,
	homeDirectory = homedir(),
	logger?: Pick<KernelLogger, "warn">,
): (cwd?: string, fallbackToHome?: boolean) => Promise<TerminalCwdResolution> {
	const home = async () => {
		try {
			return await realpath(homeDirectory);
		} catch {
			throw new KernelError("VALIDATION", "The user home directory does not exist.");
		}
	};
	const fallback = async (
		requested: string,
		reason: TerminalCwdFallbackReason,
		error?: unknown,
	): Promise<TerminalCwdResolution> => {
		logger?.warn(
			"Terminal started in the home directory because the session folder is unavailable.",
			{
				requested,
				reason,
				...(error === undefined ? {} : { error }),
			},
		);
		return { cwd: await home(), fallback: { requested, reason } };
	};
	return async (cwd, fallbackToHome) => {
		if (cwd === undefined) return { cwd: await home() };
		const handle = workspaces();
		if (!handle) {
			if (fallbackToHome) return fallback(cwd, "workspaces-unavailable");
			throw new KernelError("UNAVAILABLE", "Workspaces aren't available.");
		}
		let canonical: string;
		try {
			canonical = await realpath(cwd);
		} catch (error) {
			if (fallbackToHome) {
				const code = pathErrorCode(error);
				return fallback(
					cwd,
					code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable",
					error,
				);
			}
			throw new KernelError("VALIDATION", "The terminal workspace does not exist.");
		}
		const authorization = await handle.methods.authorize({ path: canonical, rule: "primary" });
		if (!authorization.allowed) {
			if (fallbackToHome) return fallback(cwd, "unauthorized");
			throw new KernelError("VALIDATION", "Terminal cwd is not a registered primary workspace.");
		}
		return { cwd: authorization.path ?? canonical };
	};
}

function pathErrorCode(error: unknown): string | undefined {
	return typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof error.code === "string"
		? error.code
		: undefined;
}
