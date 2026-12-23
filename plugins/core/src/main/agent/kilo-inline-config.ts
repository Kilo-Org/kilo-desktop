import { pathToFileURL } from "node:url";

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
 *
 * The rules sit under `bash*`, not `bash`: Kilo deep-merges inline config, so
 * an object under `bash` would replace a user's scalar `"bash": "allow"`
 * (which Kilo writes for existing users) and drop them back to Kilo's default
 * table. `bash*` is a separate key that still matches the `bash` permission,
 * and Kilo evaluates the last matching rule, so these rules come after the
 * defaults and every user or project `bash` rule. `"tar *"` also matches a
 * bare `tar`. A per-agent `agent.<name>.permission` rule still takes
 * precedence.
 *
 * Never add an `allow` here, not even for `.env.example`: it would override a
 * user's `ask` or `deny`. So the `.env` rules also ask about sample files.
 */
const COMMAND_PERMISSION: Readonly<Record<string, Record<string, PermissionAction>>> = {
	"bash*": {
		"tar *": "ask",
		"unzip *": "ask",
		"gzip *": "ask",
		"gunzip *": "ask",
		"cp *.env*": "ask",
		"mv *.env*": "ask",
		"type *.env*": "ask",
		"ls *env:*": "ask",
		"cat *env:*": "ask",
		"type *env:*": "ask",
	},
};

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
 * - Makes archive commands and secret reads ask (see `COMMAND_PERMISSION`).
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
): string {
	const config: {
		indexing: { kilo: { baseUrl: string } };
		permission: typeof COMMAND_PERMISSION;
		plugin?: string[];
		instructions?: string[];
	} = {
		indexing: { kilo: { baseUrl } },
		permission: COMMAND_PERMISSION,
	};
	if (pluginFiles.length > 0) {
		config.plugin = pluginFiles.map((file) => pathToFileURL(file).href);
	}
	if (globalInstructionsFile) config.instructions = [globalInstructionsFile];
	return JSON.stringify(config);
}
