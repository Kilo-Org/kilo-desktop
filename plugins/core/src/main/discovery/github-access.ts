/**
 * The person's opt-in to reading GitHub, one per Kilo account + org. It records
 * which GitHub account they approved, never a credential: the GitHub CLI is shared
 * by the whole computer and can switch accounts, so each run compares the two.
 * Disconnecting forgets the opt-in and leaves the CLI signed in.
 */
import { createHash } from "node:crypto";

import { KernelError, mainHost, type PluginSdk } from "@kilo-desktop/kernel";
import { z } from "zod";

import type { Grant } from "./authorization";
import { GithubCliError, type GithubQuery } from "./github-cli";

const VIEWER = "query { viewer { databaseId login } }";
const viewerSchema = z.object({ viewer: z.object({ databaseId: z.number(), login: z.string() }) });

const connectFailures = {
	missing: "Install the GitHub CLI from https://cli.github.com, then connect again.",
	"signed-out": "Run `gh auth login` in a terminal, then connect again.",
	failed: "Could not reach GitHub. Try again.",
};

/** The GitHub account the CLI is using now. */
export async function githubViewer(query: GithubQuery, signal: AbortSignal) {
	const viewer = viewerSchema.safeParse((await query(VIEWER, {}, signal)).data).data?.viewer;
	if (!viewer) throw new GithubCliError("failed");
	return { accountId: String(viewer.databaseId), login: viewer.login };
}

export function createGithubAccess(sdk: PluginSdk, query: GithubQuery) {
	const approval = (owner: string) =>
		mainHost(sdk).storage.kv<{ accountId: string | null; login: string }>({
			namespace: `discovery-github-${createHash("sha256").update(owner).digest("hex")}`,
			defaults: { accountId: null, login: "" },
		});
	return {
		async connect(owner: string, signal: AbortSignal): Promise<Grant> {
			const { accountId, login } = await githubViewer(query, signal).catch((error: unknown) => {
				signal.throwIfAborted();
				const reason = error instanceof GithubCliError ? error.reason : "failed";
				throw new KernelError("UNAVAILABLE", connectFailures[reason]);
			});
			signal.throwIfAborted();
			approval(owner).set({ accountId, login });
			return { accountId, label: login, scopes: [] };
		},
		get(owner: string): Grant | null {
			const { accountId, login } = approval(owner).snapshot();
			return accountId ? { accountId, label: login, scopes: [] } : null;
		},
		disconnect(owner: string) {
			approval(owner).clear();
		},
	};
}
