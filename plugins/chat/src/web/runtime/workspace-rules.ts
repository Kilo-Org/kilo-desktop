import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import { directoryClient } from "./kilo-client";

/** One project instruction file Kilo reports for a folder (`config.rules`). */
export interface RulesFile {
	readonly name: string;
	readonly path: string;
	readonly exists: boolean;
	readonly editable: boolean;
	readonly content: string;
}

/** A folder's project instruction files, and the `AGENTS.md` Kilo writes for it. */
export interface FolderRules {
	readonly directory: string;
	readonly target: string;
	readonly files: readonly RulesFile[];
}

/** Reads a folder's rules; undefined when the server can't say (older Kilo builds). */
export type RulesReader = (directory: string) => Promise<FolderRules | undefined>;

/**
 * The project instruction files Kilo loads for `directory`. Undefined when the
 * server has no `config.rules` (older builds); any other failure throws so a
 * caller can tell an unsupported server from a transient error.
 */
export async function readFolderRules(
	connection: ServerConnection,
	directory: string,
): Promise<FolderRules | undefined> {
	const { data, response } = await directoryClient(connection, directory).config.rules(
		{},
		{ throwOnError: false },
	);
	if (data && Array.isArray(data.files)) {
		return { directory, target: data.target, files: data.files };
	}
	// 404/405: an older build without the route. Anything else is a real
	// failure (5xx, network, abort) that the caller should surface or retry.
	if (response?.status === 404 || response?.status === 405) return undefined;
	throw new Error(
		`Could not read instructions for ${directory}${response ? ` (${String(response.status)})` : ""}`,
	);
}

/**
 * Creates or replaces the project `AGENTS.md` Kilo loads for `directory`,
 * answering the folder's rules after the write. Unconditional: the server
 * takes no precondition, so callers can't make it create-only.
 */
export async function writeFolderRules(
	connection: ServerConnection,
	directory: string,
	content: string,
): Promise<FolderRules> {
	const { data } = await directoryClient(connection, directory).config.rulesUpdate(
		{ content },
		{ throwOnError: true },
	);
	return { directory, target: data.target, files: data.files };
}
