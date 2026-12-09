import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";

import { KernelError } from "@kilo-desktop/kernel";

import { pluginRelativePath } from "./plugin-relative-path.js";

/**
 * Reads a user plugin shared as a zip: the plugin's folder zipped either
 * from inside (plugin.json at the top) or as the folder itself (one top-level
 * folder holding plugin.json, as Finder's Compress makes it).
 *
 * The archive is untrusted input, so nothing is written here: entries are
 * streamed into memory in bounded chunks, with paths that could leave the
 * plugin's folder refused, declared header sizes checked up front, and actual
 * inflated bytes counted on every chunk so forged headers cannot exhaust
 * memory. What the scanner ignores (dot entries, `node_modules`, macOS
 * metadata) is left out. The caller writes the files and validates the plugin
 * like any.
 */
export interface ArchiveLimits {
	readonly maxFiles: number;
	readonly maxBytes: number;
}

const MANIFEST_FILE = "plugin.json";
// 16 KiB compressed input caps worst-case single-chunk deflate expansion (~16 MB) before aborting.
const CHUNK_BYTES = 16 * 1024;

function isZipSignature(archive: Uint8Array): boolean {
	if (archive.byteLength < 4 || archive[0] !== 0x50 || archive[1] !== 0x4b) return false;
	return (
		(archive[2] === 0x03 && archive[3] === 0x04) || (archive[2] === 0x05 && archive[3] === 0x06)
	);
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
	if (chunks.length === 0) return new Uint8Array(0);
	if (chunks.length === 1) return chunks[0]!;
	const out = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

function refuse(message: string): never {
	throw new KernelError("VALIDATION", message);
}

/** An entry's path inside the plugin, or undefined for directories and what the scanner ignores. */
function entryPath(name: string): string | undefined {
	const normalized = pluginRelativePath(name);
	if (normalized === undefined) {
		refuse(`The archive has a file outside the plugin's folder ("${name}").`);
	}
	if (normalized.endsWith("/") || name.endsWith("/")) return undefined;
	const segments = normalized.split("/");
	if (segments[0] === "__MACOSX") return undefined;
	if (segments.some((segment) => segment.startsWith(".") || segment === "node_modules")) {
		return undefined;
	}
	return normalized;
}

export async function readPluginArchive(
	archive: Uint8Array,
	limits: ArchiveLimits,
): Promise<Map<string, Uint8Array>> {
	if (!isZipSignature(archive)) {
		refuse("That file isn't a zip archive.");
	}
	const tooLarge = (): never =>
		refuse(
			`The plugin is too large (over ${limits.maxFiles} files or ${limits.maxBytes / 1024 / 1024} MB unpacked).`,
		);

	const files = new Map<string, Uint8Array>();
	let totalEntries = 0;
	let fileCount = 0;
	let totalBytes = 0;
	// Bound total local headers too (including ignored entries and directories)
	// because fflate's Unzip keeps an unbounded header array with O(N^2) unshift.
	const maxTotalEntries = limits.maxFiles * 4;

	const unzipper = new Unzip();
	unzipper.register(UnzipPassThrough);
	unzipper.register(UnzipInflate);

	unzipper.onfile = (file) => {
		totalEntries += 1;
		if (totalEntries > maxTotalEntries) tooLarge();
		const relative = entryPath(file.name);
		if (relative === undefined) return;
		fileCount += 1;
		const declared = Math.max(file.originalSize ?? 0, file.size ?? 0);
		if (
			fileCount > limits.maxFiles ||
			declared > limits.maxBytes ||
			totalBytes + declared > limits.maxBytes
		) {
			tooLarge();
		}
		const chunks: Uint8Array[] = [];
		let entryBytes = 0;
		file.ondata = (err, chunk, final) => {
			if (err) throw err;
			totalBytes += chunk.byteLength;
			if (totalBytes > limits.maxBytes) tooLarge();
			entryBytes += chunk.byteLength;
			chunks.push(chunk);
			if (final) {
				files.set(relative, concatChunks(chunks, entryBytes));
			}
		};
		file.start();
	};

	try {
		for (let offset = 0; offset < archive.byteLength; offset += CHUNK_BYTES) {
			const end = Math.min(offset + CHUNK_BYTES, archive.byteLength);
			unzipper.push(archive.subarray(offset, end), end === archive.byteLength);
			if (end < archive.byteLength) {
				// Yield between chunks so a large archive never stalls the main-process event loop.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await new Promise<void>((resolve) => setImmediate(resolve));
			}
		}
	} catch (error) {
		if (error instanceof KernelError) throw error;
		refuse("That file isn't a zip archive.");
	}

	return unwrapSingleFolder(files);
}

/** Moves a plugin zipped as its folder up to the top, so plugin.json is at the root. */
function unwrapSingleFolder(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
	if (files.has(MANIFEST_FILE)) return files;
	const tops = new Set([...files.keys()].map((file) => file.split("/")[0]));
	const [top] = tops;
	if (
		tops.size === 1 &&
		top !== undefined &&
		files.has(`${top}/${MANIFEST_FILE}`) &&
		// A file named like the folder would have no path once unwrapped.
		!files.has(top)
	) {
		return new Map(
			[...files].map(([file, content]) => [file.slice(top.length + 1), content] as const),
		);
	}
	refuse(`The archive has no ${MANIFEST_FILE} at its top, or in a single folder at its top.`);
}
