import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import {
	CELLD_RELEASE,
	celldDownloadUrl,
	getCelldArtifact,
	type CelldArtifact,
} from "../artifacts.js";
import { acquireArchive, replaceDirectory, sha256 } from "./staging-utils.js";

export const CELLD_STAGE_MANIFEST = "staged.json";

export interface CelldStageManifest {
	readonly schemaVersion: 1;
	readonly releaseTag: string;
	readonly target: string;
	readonly assetName: string;
	readonly archiveBytes: number;
	readonly archiveSha256: string;
	readonly bytes: number;
	readonly sha256: string;
}

export interface StageCelldOptions {
	readonly resourceRoot: string;
	readonly platform?: NodeJS.Platform;
	readonly arch?: NodeJS.Architecture;
	readonly artifact?: CelldArtifact;
	/** Local gzipped release archive override (for offline testing or pre-fetched archives). */
	readonly sourceArchivePath?: string;
	readonly fetch?: typeof fetch;
	readonly timeoutMs?: number;
	readonly retryDelayMs?: number;
}

export type StageCelldResult =
	| {
			readonly skipped: true;
			readonly staged: false;
			readonly target: string;
	  }
	| {
			readonly skipped: false;
			readonly staged: boolean;
			readonly artifact: CelldArtifact;
			readonly executablePath: string;
			readonly targetDirectory: string;
	  };

export async function isNativeExecutable(
	filePath: string,
	platform: NodeJS.Platform,
): Promise<boolean> {
	const file = await open(filePath, "r");
	try {
		const magic = Buffer.alloc(4);
		const { bytesRead } = await file.read(magic, 0, magic.length, 0);
		if (bytesRead !== magic.length) return false;
		if (platform === "linux") return magic.readUInt32BE(0) === 0x7f454c46;
		if (platform === "darwin") {
			const word = magic.readUInt32BE(0);
			return [0xfeedfacf, 0xfeedface, 0xcffaedfe, 0xcefaedfe, 0xcafebabe].includes(word);
		}
		return false;
	} finally {
		await file.close();
	}
}

async function existingStageIsCurrent(
	targetDirectory: string,
	artifact: CelldArtifact,
): Promise<boolean> {
	try {
		const executablePath = path.join(targetDirectory, artifact.executable);
		const manifest = JSON.parse(
			await readFile(path.join(targetDirectory, CELLD_STAGE_MANIFEST), "utf8"),
		) as CelldStageManifest;
		const executable = await readFile(executablePath);
		const info = await stat(executablePath);
		return (
			info.isFile() &&
			(info.mode & 0o111) !== 0 &&
			(await isNativeExecutable(executablePath, artifact.platform)) &&
			manifest.schemaVersion === 1 &&
			manifest.releaseTag === CELLD_RELEASE.tag &&
			manifest.target === artifact.target &&
			manifest.assetName === artifact.assetName &&
			manifest.archiveBytes === artifact.bytes &&
			manifest.archiveSha256 === artifact.sha256 &&
			executable.byteLength === manifest.bytes &&
			sha256(executable) === manifest.sha256
		);
	} catch {
		return false;
	}
}

/**
 * Downloads, verifies, and decompresses the pinned `celld` binary for the
 * target platform into `<resourceRoot>/<target>/celld`. Unsupported platforms
 * return `{ skipped: true, staged: false }` so cross-platform installs succeed.
 */
export async function stageCelld(options: StageCelldOptions): Promise<StageCelldResult> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const artifact = options.artifact ?? getCelldArtifact(platform, arch);
	if (!artifact) {
		return { skipped: true, staged: false, target: `${platform}-${arch}` };
	}

	const targetDirectory = path.join(options.resourceRoot, artifact.target);
	const executablePath = path.join(targetDirectory, artifact.executable);
	if (await existingStageIsCurrent(targetDirectory, artifact)) {
		return {
			skipped: false,
			staged: false,
			artifact,
			executablePath,
			targetDirectory,
		};
	}

	const archive = await acquireArchive({
		url: celldDownloadUrl(artifact),
		assetName: artifact.assetName,
		...(options.sourceArchivePath ? { sourceArchivePath: options.sourceArchivePath } : {}),
		...(options.fetch ? { fetch: options.fetch } : {}),
		...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
		...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
	});
	if (archive.byteLength !== artifact.bytes) {
		throw new Error(
			`celld size mismatch for ${artifact.assetName}: expected ${artifact.bytes}, got ${archive.byteLength}`,
		);
	}
	const archiveDigest = sha256(archive);
	if (archiveDigest !== artifact.sha256) {
		throw new Error(
			`celld SHA-256 mismatch for ${artifact.assetName}: expected ${artifact.sha256}, got ${archiveDigest}`,
		);
	}

	const binary = gunzipSync(archive);
	await mkdir(options.resourceRoot, { recursive: true });
	const workingDirectory = await mkdtemp(path.join(options.resourceRoot, ".celld-stage-"));
	try {
		const stagedExecutable = path.join(workingDirectory, artifact.executable);
		await writeFile(stagedExecutable, binary, { mode: 0o755 });
		await chmod(stagedExecutable, 0o755);
		if (!(await isNativeExecutable(stagedExecutable, artifact.platform))) {
			throw new Error(
				`decompressed ${artifact.assetName} is not a valid ${artifact.platform} executable`,
			);
		}
		const manifest: CelldStageManifest = {
			schemaVersion: 1,
			releaseTag: CELLD_RELEASE.tag,
			target: artifact.target,
			assetName: artifact.assetName,
			archiveBytes: artifact.bytes,
			archiveSha256: artifact.sha256,
			bytes: binary.byteLength,
			sha256: sha256(binary),
		};
		await writeFile(
			path.join(workingDirectory, CELLD_STAGE_MANIFEST),
			`${JSON.stringify(manifest, null, 2)}\n`,
		);
		await replaceDirectory(targetDirectory, workingDirectory);
	} catch (error) {
		await rm(workingDirectory, { recursive: true, force: true });
		throw error;
	}

	return {
		skipped: false,
		staged: true,
		artifact,
		executablePath,
		targetDirectory,
	};
}
