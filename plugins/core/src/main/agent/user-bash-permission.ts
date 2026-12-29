import { readFile } from "node:fs/promises";
import path from "node:path";

import { parse } from "jsonc-parser";

import { GLOBAL_CONFIG_CANDIDATES } from "./global-config-file.js";

/** A `permission.bash` value: a scalar for every command, or a pattern→action map. */
export type BashPermission = string | Record<string, string>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Pulls `permission.bash` from one parsed Kilo config, keeping only string actions. */
function bashOf(config: unknown): BashPermission | undefined {
	if (!isRecord(config) || !isRecord(config.permission)) return undefined;
	const bash = config.permission.bash;
	if (typeof bash === "string") return bash;
	if (!isRecord(bash)) return undefined;
	const entries = Object.entries(bash).filter(
		(entry): entry is [string, string] => typeof entry[1] === "string",
	);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

async function readConfig(filePath: string): Promise<unknown> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf8");
	} catch {
		return undefined;
	}
	if (raw.trim() === "") return undefined;
	try {
		return parse(raw, [], { allowTrailingComma: true, disallowComments: false });
	} catch {
		return undefined;
	}
}

/**
 * The `permission.bash` policy Kilo sees from each given config directory (the
 * first config file that exists in each), so Desktop's inline guards can avoid
 * weakening a command a person already denied. Project configs aren't included:
 * the server serves many directories, so there is no single project here.
 */
export async function readUserBashPermissions(
	directories: readonly string[],
): Promise<BashPermission[]> {
	const found: BashPermission[] = [];
	for (const directory of directories) {
		for (const name of GLOBAL_CONFIG_CANDIDATES) {
			const config = await readConfig(path.join(directory, name));
			if (config === undefined) continue;
			const bash = bashOf(config);
			if (bash !== undefined) found.push(bash);
			break;
		}
	}
	return found;
}
