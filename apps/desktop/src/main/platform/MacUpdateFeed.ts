import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const UPDATE_FILE_NAME = "update.json";

/** One `updateTo` entry from a macOS `RELEASES.json`: what Squirrel.Mac downloads. */
export type MacUpdate = { readonly url: string } & Readonly<Record<string, unknown>>;

/**
 * The local file Squirrel.Mac reads its update from. Squirrel runs in its
 * default (update server) mode against this `file://` URL, where it compares
 * no versions and downloads the one update the file names; the updater writes
 * it only after deciding, by semver, that the update is newer than this build.
 * The file always holds a complete update entry: it is replaced atomically, so
 * Squirrel never reads a partial write.
 */
export class MacUpdateFeed {
	readonly #directory: string;

	constructor(directory: string) {
		this.#directory = directory;
	}

	get url(): string {
		return pathToFileURL(path.join(this.#directory, UPDATE_FILE_NAME)).href;
	}

	async write(update: MacUpdate): Promise<void> {
		await mkdir(this.#directory, { recursive: true });
		const target = path.join(this.#directory, UPDATE_FILE_NAME);
		const partial = `${target}.partial`;
		await writeFile(partial, JSON.stringify(update));
		await rename(partial, target);
	}
}
