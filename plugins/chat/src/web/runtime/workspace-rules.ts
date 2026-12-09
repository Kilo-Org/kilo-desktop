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
 * The project instruction files Kilo loads for `directory`. Undefined when
 * the server has no `config.rules` (older builds) or can't read them: callers
 * show the instructions as unavailable rather than failing the chat.
 */
export async function readFolderRules(
	connection: ServerConnection,
	directory: string,
): Promise<FolderRules | undefined> {
	const { data } = await directoryClient(connection, directory)
		.config.rules({}, { throwOnError: false })
		.catch(() => ({ data: undefined }));
	if (!data || !Array.isArray(data.files)) return undefined;
	return { directory, target: data.target, files: data.files };
}

/**
 * Creates or replaces the project `AGENTS.md` Kilo loads for `directory`,
 * answering the folder's rules after the write.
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
