import { readFile } from "node:fs/promises";
import path from "node:path";

import { parse } from "jsonc-parser";

import { matchShellPattern } from "../work-style/shell-permission.js";
import { GLOBAL_CONFIG_LOAD_ORDER } from "./global-config-file.js";

/** A `permission.bash` policy as a pattern→action map, after Kilo's merge. */
export type BashPermission = Record<string, string>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Merges one `permission` value onto the layer: a scalar becomes `{ "*": X }`. */
function mergeValue(layer: Record<string, string | null>, value: unknown): void {
	if (typeof value === "string") {
		layer["*"] = value;
		return;
	}
	if (!isRecord(value)) return;
	for (const [pattern, action] of Object.entries(value)) {
		if (typeof action === "string" || action === null) layer[pattern] = action;
	}
}

/**
 * One config's `bash` policy as patterns to merge. Kilo applies a permission
 * key to the `bash` tool when the key matches it as a wildcard, so `bash*` (the
 * key Desktop's own guards use) and `bash` both count; later keys win. A scalar
 * is promoted to `{ "*": X }`, and a `null` action is kept so a later file can
 * delete a pattern an earlier one set.
 */
function bashLayer(config: unknown): Record<string, string | null> | undefined {
	if (!isRecord(config) || !isRecord(config.permission)) return undefined;
	const layer: Record<string, string | null> = {};
	let matched = false;
	for (const [key, value] of Object.entries(config.permission)) {
		if (!matchShellPattern("bash", key)) continue;
		matched = true;
		mergeValue(layer, value);
	}
	return matched ? layer : undefined;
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
 * The merged `permission.bash` for one directory: every config file that exists
 * there, merged in Kilo's load order (later wins), with a `null` action
 * deleting the pattern. Undefined when no file sets `permission.bash`.
 */
async function directoryBash(directory: string): Promise<BashPermission | undefined> {
	const configs = await Promise.all(
		GLOBAL_CONFIG_LOAD_ORDER.map((name) => readConfig(path.join(directory, name))),
	);
	const merged: Record<string, string | null> = {};
	let sawBash = false;
	// Merge in load order, so a later file wins, as Kilo's config merge does.
	for (const config of configs) {
		const layer = bashLayer(config);
		if (layer === undefined) continue;
		sawBash = true;
		Object.assign(merged, layer);
	}
	if (!sawBash) return undefined;
	const bash: BashPermission = {};
	for (const [pattern, action] of Object.entries(merged)) {
		if (action !== null) bash[pattern] = action;
	}
	return bash;
}

/**
 * The `permission.bash` policy Kilo sees from each given config directory, so
 * Desktop's inline guards can keep a command a person already denied denied.
 * Every config file in a directory is merged in Kilo's load order (as
 * `global-config-file.ts` documents), so a deny in any of them is kept and one
 * a later file deletes or re-allows is dropped. Project configs aren't
 * included: the server serves many directories, so there is no single project
 * here.
 */
export async function readUserBashPermissions(
	directories: readonly string[],
): Promise<BashPermission[]> {
	const perDirectory = await Promise.all(directories.map((directory) => directoryBash(directory)));
	return perDirectory.filter((bash): bash is BashPermission => bash !== undefined);
}
