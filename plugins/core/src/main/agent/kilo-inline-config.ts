import { pathToFileURL } from "node:url";

import { evaluateShell } from "../work-style/shell-permission.js";
import type { BashPermission } from "./user-bash-permission.js";

type PermissionAction = "allow" | "ask" | "deny";

/** A command Desktop guards, with a sample that matches its pattern for deny checks. */
interface Guard {
	readonly pattern: string;
	readonly sample: string;
}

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
 *
 * Each `sample` is a command that matches the pattern, used to ask whether a
 * person's own config already denies that command (see `guardPermission`).
 */
const GUARDS: readonly Guard[] = [
	{ pattern: "tar *", sample: "tar -xf x.tar" },
	{ pattern: "unzip *", sample: "unzip x.zip" },
	{ pattern: "gzip *", sample: "gzip x" },
	{ pattern: "gunzip *", sample: "gunzip x.gz" },
	{ pattern: "cp *.env*", sample: "cp a.env b" },
	{ pattern: "mv *.env*", sample: "mv a.env b" },
	{ pattern: "type *.env*", sample: "type a.env" },
	{ pattern: "ls *env:*", sample: "ls env:x" },
	{ pattern: "cat *env:*", sample: "cat env:x" },
	{ pattern: "type *env:*", sample: "type env:x" },
];

function asRuleMap(bash: BashPermission): Record<string, string> {
	// A scalar `"bash": "deny"` denies every command, so it applies to each guard.
	return typeof bash === "string" ? { "*": bash } : bash;
}

/** True when a person's own `bash` config already denies the guard's command. */
function alreadyDenied(guard: Guard, userBash: readonly BashPermission[]): boolean {
	return userBash.some((bash) => {
		const rules = asRuleMap(bash);
		// win32 matches case-insensitively, so a deny either way must be kept.
		return (
			evaluateShell(rules, guard.sample) === "deny" ||
			evaluateShell(rules, guard.sample, { ignoreCase: true }) === "deny"
		);
	});
}

/**
 * The `bash*` ask rules for the guards a person hasn't already denied.
 *
 * Kilo evaluates the last matching rule, and the inline config is merged after
 * every other, so a plain `"ask"` would turn a person's `deny` into `ask` and
 * weaken their policy. So a guard whose command their global or
 * `KILO_CONFIG_DIR` `bash` config denies is left out, keeping their `deny` the
 * last word; only `allow` and `ask` are raised to `ask`. Project configs can't
 * be read here (the server serves many directories), so a project-level `deny`
 * still needs the CLI to preserve it.
 *
 * The rules sit under `bash*`, not `bash`: an object under `bash` would replace
 * a person's scalar `"bash": "allow"`. `bash*` is a separate key that still
 * matches the `bash` permission. `"tar *"` also matches a bare `tar`. A
 * per-agent `agent.<name>.permission` rule still takes precedence. Never add an
 * `allow` here: it would override a person's `ask` or `deny`.
 */
export function guardPermission(
	userBash: readonly BashPermission[] = [],
): Record<string, Record<string, PermissionAction>> {
	const rules: Record<string, PermissionAction> = {};
	for (const guard of GUARDS) {
		if (!alreadyDenied(guard, userBash)) rules[guard.pattern] = "ask";
	}
	return Object.keys(rules).length > 0 ? { "bash*": rules } : {};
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
	userBash: readonly BashPermission[] = [],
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
