import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { extract as extractTar } from "tar";

import {
	PAGES_RELEASE,
	PAGES_SERVER_ARCHIVE,
	pagesServerDownloadUrl,
	type PagesServerArchive,
} from "../artifacts.js";
import { acquireArchive, replaceDirectory, sha256 } from "./staging-utils.js";

export const PAGES_STAGE_MANIFEST = "staged.json";

interface PagesStageFile {
	readonly path: string;
	readonly bytes: number;
	readonly sha256: string;
}

export interface PagesStageManifest {
	readonly schemaVersion: 1;
	readonly releaseTag: string;
	readonly buildId: string;
	readonly sourceCommit: string;
	readonly archiveSha256: string;
	readonly files: readonly PagesStageFile[];
}

export interface PagesServerRelease {
	readonly tag: string;
	readonly buildId: string;
	readonly commit: string;
	readonly repository: string;
}

export interface StagePagesServerOptions {
	readonly destinationDirectory: string;
	readonly release?: PagesServerRelease;
	readonly artifact?: PagesServerArchive;
	/** Local `.tar.gz` archive override (for tests or pre-fetched archives). */
	readonly sourceArchivePath?: string;
	readonly fetch?: typeof fetch;
	readonly retryDelayMs?: number;
	readonly extract?: (archivePath: string, destinationDirectory: string) => Promise<void>;
}

export interface StagePagesServerResult {
	readonly staged: boolean;
	readonly destinationDirectory: string;
}

const REQUIRED_FILES = [
	"build-receipt.json",
	"wrangler.json",
	"worker/index.js",
	"output/worker.js",
] as const;

function safeRelativePath(relativePath: string): void {
	if (
		!relativePath ||
		relativePath.includes("\\") ||
		relativePath.includes("\0") ||
		path.posix.isAbsolute(relativePath) ||
		relativePath.split("/").some((part) => part === "." || part === "..")
	) {
		throw new Error(`unsafe Pages server path: ${relativePath}`);
	}
}

async function collectFiles(root: string, relativeDirectory = ""): Promise<string[]> {
	const entries = await readdir(path.join(root, relativeDirectory), { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
		safeRelativePath(relativePath);
		const absolutePath = path.join(root, relativePath);
		// Build-time scan that stops on the first unsafe entry.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const info = await lstat(absolutePath);
		if (info.isSymbolicLink()) {
			throw new Error(`Pages server bundle contains a symbolic link: ${relativePath}`);
		}
		if (info.isDirectory()) files.push(...(await collectFiles(root, relativePath)));
		else if (info.isFile()) files.push(relativePath);
		else throw new Error(`Pages server bundle contains an unsupported entry: ${relativePath}`);
	}
	return files.sort();
}

export async function validatePagesServerBundle(directory: string): Promise<void> {
	for (const required of REQUIRED_FILES) {
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const info = await stat(path.join(directory, required)).catch(() => undefined);
		if (!info?.isFile()) {
			throw new Error(`Pages server bundle is missing ${required}`);
		}
	}
	const publicInfo = await stat(path.join(directory, "public")).catch(() => undefined);
	if (!publicInfo?.isDirectory()) {
		throw new Error("Pages server bundle is missing public/");
	}
}

async function writeStageManifest(
	directory: string,
	release: Pick<PagesServerRelease, "tag" | "buildId" | "commit">,
	archiveSha256: string,
): Promise<void> {
	const files = (await collectFiles(directory)).filter((file) => file !== PAGES_STAGE_MANIFEST);
	const records = await Promise.all(
		files.map(async (relativePath): Promise<PagesStageFile> => {
			const bytes = await readFile(path.join(directory, relativePath));
			return { path: relativePath, bytes: bytes.byteLength, sha256: sha256(bytes) };
		}),
	);
	const manifest: PagesStageManifest = {
		schemaVersion: 1,
		releaseTag: release.tag,
		buildId: release.buildId,
		sourceCommit: release.commit,
		archiveSha256,
		files: records,
	};
	await writeFile(
		path.join(directory, PAGES_STAGE_MANIFEST),
		`${JSON.stringify(manifest, null, 2)}\n`,
	);
}

export async function validateStagedPagesServer(
	directory: string,
	release: Pick<PagesServerRelease, "tag" | "buildId" | "commit"> = PAGES_RELEASE,
	archiveSha256: string = PAGES_SERVER_ARCHIVE.sha256,
): Promise<PagesStageManifest> {
	await validatePagesServerBundle(directory);
	const manifest = JSON.parse(
		await readFile(path.join(directory, PAGES_STAGE_MANIFEST), "utf8"),
	) as PagesStageManifest;
	if (
		manifest.schemaVersion !== 1 ||
		manifest.releaseTag !== release.tag ||
		manifest.buildId !== release.buildId ||
		manifest.sourceCommit !== release.commit ||
		manifest.archiveSha256 !== archiveSha256 ||
		!Array.isArray(manifest.files)
	) {
		throw new Error("Pages staging manifest does not match the pinned release");
	}
	const actualFiles = (await collectFiles(directory)).filter(
		(file) => file !== PAGES_STAGE_MANIFEST,
	);
	if (
		actualFiles.length !== manifest.files.length ||
		actualFiles.some((file, index) => manifest.files[index]?.path !== file)
	) {
		throw new Error("Pages staging manifest does not exactly cover the staged bundle");
	}
	for (const record of manifest.files) {
		safeRelativePath(record.path);
		if (
			!Number.isSafeInteger(record.bytes) ||
			record.bytes < 0 ||
			!/^[a-f0-9]{64}$/.test(record.sha256)
		) {
			throw new Error(`invalid Pages staging manifest record: ${record.path}`);
		}
		// One file in memory at a time, stopping at the first checksum mismatch.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const bytes = await readFile(path.join(directory, record.path));
		if (bytes.byteLength !== record.bytes || sha256(bytes) !== record.sha256) {
			throw new Error(`Pages bundle checksum mismatch: ${record.path}`);
		}
	}
	return manifest;
}

async function extractPagesArchive(
	archivePath: string,
	destinationDirectory: string,
): Promise<void> {
	await extractTar({
		cwd: destinationDirectory,
		file: archivePath,
		preservePaths: false,
		strict: true,
		unlink: true,
		filter(entryPath, entry) {
			const normalized = path.posix.normalize(entryPath);
			if (
				!normalized ||
				normalized === "." ||
				path.posix.isAbsolute(entryPath) ||
				entryPath.includes("\\") ||
				entryPath.includes("\0") ||
				entryPath.split("/").some((part) => part === "..")
			) {
				throw new Error(`unsafe Pages archive path: ${entryPath}`);
			}
			if (!("type" in entry) || !["File", "OldFile", "Directory"].includes(entry.type)) {
				throw new Error(`unsupported Pages archive entry: ${entryPath}`);
			}
			return true;
		},
	});
}

export async function stagePagesServer(
	options: StagePagesServerOptions,
): Promise<StagePagesServerResult> {
	const release = options.release ?? PAGES_RELEASE;
	const artifact = options.artifact ?? PAGES_SERVER_ARCHIVE;
	try {
		await validateStagedPagesServer(options.destinationDirectory, release, artifact.sha256);
		return { staged: false, destinationDirectory: options.destinationDirectory };
	} catch {
		// Not staged yet, or stale/tampered — download and verify.
	}

	const archive = await acquireArchive({
		url: pagesServerDownloadUrl(release, artifact),
		assetName: artifact.assetName,
		...(options.sourceArchivePath ? { sourceArchivePath: options.sourceArchivePath } : {}),
		...(options.fetch ? { fetch: options.fetch } : {}),
		...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
	});
	if (archive.byteLength !== artifact.bytes) {
		throw new Error(
			`Pages server size mismatch for ${artifact.assetName}: expected ${artifact.bytes}, got ${archive.byteLength}`,
		);
	}
	const archiveDigest = sha256(archive);
	if (archiveDigest !== artifact.sha256) {
		throw new Error(
			`Pages server SHA-256 mismatch for ${artifact.assetName}: expected ${artifact.sha256}, got ${archiveDigest}`,
		);
	}

	await mkdir(path.dirname(options.destinationDirectory), { recursive: true });
	const workingDirectory = await mkdtemp(
		path.join(path.dirname(options.destinationDirectory), ".pages-server-download-"),
	);
	const archivePath = path.join(workingDirectory, artifact.assetName);
	const stagedDirectory = path.join(workingDirectory, "pages-server");
	try {
		await writeFile(archivePath, archive);
		await mkdir(stagedDirectory);
		await (options.extract ?? extractPagesArchive)(archivePath, stagedDirectory);
		await validatePagesServerBundle(stagedDirectory);
		await writeStageManifest(stagedDirectory, release, artifact.sha256);
		await validateStagedPagesServer(stagedDirectory, release, artifact.sha256);
		await replaceDirectory(options.destinationDirectory, stagedDirectory);
	} finally {
		await rm(workingDirectory, { recursive: true, force: true });
	}
	return { staged: true, destinationDirectory: options.destinationDirectory };
}
