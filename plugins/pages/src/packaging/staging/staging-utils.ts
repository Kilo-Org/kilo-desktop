import { createHash } from "node:crypto";
import { readFile, rename, rm } from "node:fs/promises";

const DEFAULT_TIMEOUT_MS = 120_000;
const DOWNLOAD_RETRY = { attempts: 3, delayMs: 250 } as const;

export function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function isRetryableDownloadStatus(status: number): boolean {
	return status === 429 || status >= 500;
}

export async function acquireArchive(options: {
	readonly url: string;
	readonly assetName: string;
	readonly sourceArchivePath?: string;
	readonly fetch?: typeof fetch;
	readonly timeoutMs?: number;
	readonly retryDelayMs?: number;
}): Promise<Buffer> {
	if (options.sourceArchivePath) return readFile(options.sourceArchivePath);
	const fetchImpl = options.fetch ?? fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const retryDelayMs = options.retryDelayMs ?? DOWNLOAD_RETRY.delayMs;
	let lastError: Error | undefined;
	for (let attempt = 0; attempt < DOWNLOAD_RETRY.attempts; attempt++) {
		if (attempt > 0) {
			await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
		}
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const response = await fetchImpl(options.url, {
				redirect: "follow",
				signal: controller.signal,
			});
			if (response.ok) return Buffer.from(await response.arrayBuffer());
			const error = new Error(`could not download ${options.assetName}: HTTP ${response.status}`);
			if (!isRetryableDownloadStatus(response.status)) throw error;
			lastError = error;
		} catch (error) {
			const err = error instanceof Error ? error : new Error(String(error));
			const httpStatus = /^could not download .+: HTTP (\d+)$/.exec(err.message);
			if (httpStatus !== null && !isRetryableDownloadStatus(Number(httpStatus[1]))) {
				throw err;
			}
			lastError = err;
			if (attempt === DOWNLOAD_RETRY.attempts - 1) throw err;
		} finally {
			clearTimeout(timer);
		}
	}
	throw lastError ?? new Error(`could not download ${options.assetName}`);
}

export async function replaceDirectory(
	targetDirectory: string,
	stagedDirectory: string,
): Promise<void> {
	const backupDirectory = `${targetDirectory}.previous`;
	await rm(backupDirectory, { recursive: true, force: true });
	try {
		await rename(targetDirectory, backupDirectory);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	try {
		await rename(stagedDirectory, targetDirectory);
		await rm(backupDirectory, { recursive: true, force: true });
	} catch (error) {
		try {
			await rename(backupDirectory, targetDirectory);
		} catch {
			// Preserve the original replacement error if there was no backup.
		}
		throw error;
	}
}
