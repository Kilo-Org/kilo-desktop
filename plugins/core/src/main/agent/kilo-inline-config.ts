import { pathToFileURL } from "node:url";

import type { BashPermission } from "./user-bash-permission.js";

type PermissionAction = "allow" | "ask" | "deny";

/**
 * Shell commands Kilo's built-in bash table allows without a prompt, though
 * they can do harm. Desktop makes them ask until the CLI covers them:
 *
 * - Archive commands: Kilo never checks where they write, so
 *   `tar -xf x.tar -C ~/.config/kilo` can drop a `kilo.json` that allows every
 *   tool.
 * - `cp`/`mv` of a `.env` file: the copy has a name no rule guards, so
 *   `cp .env x.txt` then `cat x.txt` reads the secrets.
 * - `type` of a `.env` file: it prints the file on Windows (see
 *   `windowsEnvGuards`, which covers only the Review-first table).
 * - `ls`/`cat`/`type` of PowerShell's `Env:` drive: it dumps the environment,
 *   as `printenv` does. A path through a variable (`ls $env:TEMP`) also asks.
 */
const GUARD_PATTERNS: readonly string[] = [
	"tar *",
	"unzip *",
	"gzip *",
	"gunzip *",
	"cp *.env*",
	"mv *.env*",
	"type *.env*",
	"ls *env:*",
	"cat *env:*",
	"type *env:*",
];

/** Kilo promotes a scalar `"bash": X` to `{ "*": X }`, so a scalar deny covers every command. */
function asRuleMap(bash: string | BashPermission): Record<string, string> {
	return typeof bash === "string" ? { "*": bash } : bash;
}

/**
 * The person's own `bash` policy as Kilo resolves it across the config layers
 * Desktop can read (their global `~/.config/kilo` first, then `KILO_CONFIG_DIR`
 * on top), with scalars promoted. A later layer's value for a pattern wins, as
 * Kilo's deep-merge does.
 */
function mergeUserBash(userBash: readonly (string | BashPermission)[]): Record<string, string> {
	const merged: Record<string, string> = {};
	for (const bash of userBash) Object.assign(merged, asRuleMap(bash));
	return merged;
}

/**
 * Desktop's `bash*` permission rules: an `ask` for each guarded command,
 * followed by every `deny` the person set.
 *
 * Kilo evaluates the last matching rule, and the inline config is merged after
 * every other config, so a bare `"ask"` would turn a person's `deny` into
 * `ask` and weaken their policy. Re-stating their `deny` rules after the guards
 * keeps a denied command denied (the deny is the later, winning rule) whatever
 * its pattern, while the guards still raise an `allow` to `ask` everywhere the
 * person didn't deny. Only `ask` and the person's own `deny` are emitted, never
 * an `allow`.
 *
 * Reads only the global and `KILO_CONFIG_DIR` layers, so a project-level `deny`
 * still needs the CLI to preserve it. A person's `allow` that sits after their
 * own `deny` for an overlapping pattern becomes a `deny` here (strictly more
 * restrictive, never less).
 *
 * The rules sit under `bash*`, not `bash`: an object under `bash` would replace
 * a person's scalar `"bash": "allow"`. `bash*` is a separate key that still
 * matches the `bash` permission. `"tar *"` also matches a bare `tar`. A
 * per-agent `agent.<name>.permission` rule still takes precedence.
 */
export function guardPermission(
	userBash: readonly (string | BashPermission)[] = [],
): Record<string, Record<string, PermissionAction>> {
	const rules: Record<string, PermissionAction> = {};
	for (const pattern of GUARD_PATTERNS) rules[pattern] = "ask";
	// The person's denials come last, so a denied command stays denied. Delete
	// before re-inserting: overwriting a key keeps its original position, which
	// would leave a deny that shares a guard's pattern ahead of a later guard.
	for (const [pattern, action] of Object.entries(mergeUserBash(userBash))) {
		if (action !== "deny") continue;
		delete rules[pattern];
		rules[pattern] = "deny";
	}
	return { "bash*": rules };
}

/**
 * Desktop's inline Kilo config, passed as `KILO_CONFIG_CONTENT`. Kilo
 * deep-merges it after the global, project and `KILO_CONFIG_DIR` configs, so
 * its values win over theirs.
 *
 * - Pins the embedder origin, so a project `.kilo/kilo.json` cannot repoint
 *   it. The chat/model-list origin is steered by `KILO_API_URL`, not pinned
 *   here: the CLI derives those paths from `provider.kilo.options.baseURL` in
 *   a way no single value serves correctly.
 * - Loads Desktop's managed plugins (see `managed-kilo-plugins.ts`).
 * - Makes archive commands and secret reads ask, except where a person's own
 *   `bash` config already denies them (see `guardPermission`).
 * - Lists the user's global `AGENTS.md` (`globalInstructionsFile`) as an
 *   instruction file. Kilo looks for its global `AGENTS.md` in
 *   `KILO_CONFIG_DIR` only once that is set, and Desktop sets it to its own
 *   folder, so the CLI's `~/.config/kilo/AGENTS.md` would never load. Kilo
 *   unions `instructions` across configs and skips a path that doesn't exist,
 *   and reads the file on every turn, so edits apply without a restart.
 */
export function kiloInlineConfigContent(
	pluginFiles: readonly string[],
	baseUrl: string,
	globalInstructionsFile?: string,
	userBash: readonly (string | BashPermission)[] = [],
): string {
	const config: {
		indexing: { kilo: { baseUrl: string } };
		permission: Record<string, Record<string, PermissionAction>>;
		plugin?: string[];
		instructions?: string[];
	} = {
		indexing: { kilo: { baseUrl } },
		permission: guardPermission(userBash),
	};
	if (pluginFiles.length > 0) {
		config.plugin = pluginFiles.map((file) => pathToFileURL(file).href);
	}
	if (globalInstructionsFile) config.instructions = [globalInstructionsFile];
	return JSON.stringify(config);
}
