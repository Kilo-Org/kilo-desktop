import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { type FileHandle, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

import type { KernelLogger } from "@kilo-desktop/kernel";

import type { LocalModel, ModelCatalogFile, ModelDownload } from "../../contracts";
import type { CatalogDownloadArtifact, ModelDownloadIdentity } from "./catalog-download";
import {
	completedBytes,
	type DownloadPart,
	type PartialSidecar,
	planParts,
	readSidecar,
	sidecarTempPath,
	writeSidecar,
} from "./download-parts";

export interface ModelDownloadManagerOptions {
	readonly modelsDir: string;
	readonly fetch: typeof globalThis.fetch;
	readonly resolveArtifact: (identity: ModelDownloadIdentity) => Promise<CatalogDownloadArtifact>;
	readonly resolveDownloadUrl: (
		artifact: CatalogDownloadArtifact,
		signal: AbortSignal,
		file?: ModelCatalogFile,
	) => Promise<string>;
	readonly addModel: (input: {
		path: string;
		name: string;
		catalog: NonNullable<LocalModel["catalog"]>;
		managedFile: true;
		sizeBytes: number;
	}) => Promise<LocalModel>;
	readonly emit: (download: ModelDownload) => void;
	readonly logger: KernelLogger;
	readonly retryDelay?: (ms: number, signal: AbortSignal) => Promise<void>;
	readonly connectTimeoutMs?: number;
	readonly idleTimeoutMs?: number;
	readonly renameRetryDelayMs?: number;
	readonly rename?: (from: string, to: string) => Promise<void>;
	readonly minPartBytes?: number;
	readonly maxPartBytes?: number;
	readonly maxConnectionsPerHost?: number;
	readonly sidecarSaveIntervalMs?: number;
	/** Lets a pre-sized partial skip zero-filling where the file system needs to be told (NTFS). */
	readonly markSparse?: (filePath: string) => Promise<void>;
}

const DOWNLOAD_CONNECT_TIMEOUT_MS = 30_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const DOWNLOAD_MAX_TRANSFER_ATTEMPTS = 8;
const DOWNLOAD_RETRY_BASE_DELAY_MS = 1_000;
const DOWNLOAD_RETRY_MAX_DELAY_MS = 30_000;
const DOWNLOAD_MAX_URL_RENEWALS = 2;
// Part count and size bounds follow Ollama's GGUF downloader.
const DOWNLOAD_TARGET_PARTS = 16;
const DOWNLOAD_MIN_PART_BYTES = 100_000_000;
const DOWNLOAD_MAX_PART_BYTES = 1_000_000_000;
// Chromium opens at most six HTTP/1.1 connections to a host; a seventh request
// would wait inside `net.fetch` with our connect timer already running.
const DOWNLOAD_MAX_CONNECTIONS_PER_HOST = 6;
const SIDECAR_SAVE_INTERVAL_MS = 2_000;
const MARK_SPARSE_TIMEOUT_MS = 5_000;
const HASH_CHUNK_BYTES = 1024 * 1024;
const WRITE_BUFFER_BYTES = 1024 * 1024;
const PARTIAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PLACE_RENAME_RETRIES = 4;
const PLACE_RENAME_RETRY_DELAY_MS = 250;
const CONTENT_RANGE = /^bytes (?<start>\d+)-(?<end>\d+)\/(?<total>\d+|\*)$/;

type ModelDownloadErrorCode =
	| "network"
	| "accessExpired"
	| "identityChanged"
	| "integrity"
	| "notPublished"
	| "diskFull"
	| "filesInUse"
	| "storage";

interface DownloadErrorOptions {
	readonly transient?: boolean;
	readonly cause?: unknown;
}

class DownloadError extends Error {
	readonly code: ModelDownloadErrorCode;
	readonly userMessage: string;
	readonly transient: boolean;

	constructor(
		code: ModelDownloadErrorCode,
		userMessage: string,
		options: DownloadErrorOptions = {},
	) {
		super(userMessage, options.cause === undefined ? undefined : { cause: options.cause });
		this.name = "DownloadError";
		this.code = code;
		this.userMessage = userMessage;
		this.transient = options.transient ?? false;
	}
}

function isDownloadError(error: unknown): error is DownloadError {
	return error instanceof DownloadError;
}

function isTransientStatus(status: number): boolean {
	return status >= 500 || status === 408 || status === 429;
}

function transferRetryDelayMs(failures: number): number {
	return Math.min(
		DOWNLOAD_RETRY_MAX_DELAY_MS,
		DOWNLOAD_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, failures - 1),
	);
}

function partLength(part: DownloadPart): number {
	return part.end - part.start;
}

function isIncomplete(part: DownloadPart): boolean {
	return part.completed < partLength(part);
}

type BodyPlan =
	/** The body holds the bytes from the requested offset up to `end`. */
	| { readonly kind: "range"; readonly end: number }
	/** The body holds the file from its first byte. */
	| { readonly kind: "whole" }
	| { readonly kind: "identityChanged"; readonly detail: string }
	| { readonly kind: "unexpected" };

/** Which bytes of the file a response body carries, judged from its status and headers. */
function planBody(
	response: Response,
	request: {
		readonly offset: number;
		readonly partEnd: number;
		readonly fileSize: number;
		readonly ranged: boolean;
	},
): BodyPlan {
	const { offset, partEnd, fileSize, ranged } = request;
	const contentRange = response.headers.get("content-range");
	const range = parseContentRange(contentRange);
	const rangeEnd =
		range !== undefined &&
		range.start === offset &&
		range.end >= offset &&
		range.end < partEnd &&
		(range.total === undefined || range.total === fileSize)
			? range.end + 1
			: undefined;
	if (response.status === 206) {
		if (!ranged) return { kind: "unexpected" };
		return rangeEnd === undefined
			? { kind: "identityChanged", detail: `Content-Range (${contentRange ?? "none"})` }
			: { kind: "range", end: rangeEnd };
	}
	if (response.status !== 200) return { kind: "unexpected" };
	const contentLength = response.headers.get("content-length");
	const length = contentLength === null ? undefined : Number(contentLength);
	if (ranged && rangeEnd !== undefined) return { kind: "range", end: rangeEnd };
	// Some proxies (including Anaconda's download endpoint) honor Range
	// requests by streaming just the requested bytes with HTTP 200.
	if (ranged && length === partEnd - offset) return { kind: "range", end: partEnd };
	if (length !== undefined && length !== fileSize) {
		return { kind: "identityChanged", detail: `Content-Length (${contentLength})` };
	}
	return { kind: "whole" };
}

async function writevFully(
	handle: FileHandle,
	chunks: readonly Uint8Array[],
	position: number,
): Promise<number> {
	let total = 0;
	for (const chunk of chunks) total += chunk.byteLength;
	let written = 0;
	let chunkIndex = 0;
	let chunkOffset = 0;
	while (written < total) {
		const slice =
			chunkOffset === 0
				? chunks.slice(chunkIndex)
				: [chunks[chunkIndex]!.subarray(chunkOffset), ...chunks.slice(chunkIndex + 1)];
		const { bytesWritten } = await handle.writev(slice, position + written);
		if (bytesWritten === 0) {
			throw new Error("Short write: wrote 0 bytes to partial download file.");
		}
		written += bytesWritten;
		let remaining = bytesWritten;
		while (remaining > 0 && chunkIndex < chunks.length) {
			const available = chunks[chunkIndex]!.byteLength - chunkOffset;
			if (remaining < available) {
				chunkOffset += remaining;
				remaining = 0;
			} else {
				remaining -= available;
				chunkIndex += 1;
				chunkOffset = 0;
			}
		}
	}
	return total;
}

async function discardPartial(partialPath: string, sidecarPath: string): Promise<void> {
	await Promise.all([rm(partialPath, { force: true }), rm(sidecarPath, { force: true })]);
}

async function markSparseOnWindows(filePath: string): Promise<void> {
	if (process.platform !== "win32") return;
	await new Promise<void>((resolve, reject) => {
		execFile(
			"fsutil",
			["sparse", "setflag", filePath],
			{ windowsHide: true, timeout: MARK_SPARSE_TIMEOUT_MS },
			(error) => {
				if (error) reject(error);
				else resolve();
			},
		);
	});
}

function hostForLog(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return "<invalid url>";
	}
}

function parseContentRange(
	value: string | null | undefined,
):
	| { readonly start: number; readonly end: number; readonly total: number | undefined }
	| undefined {
	const match = value ? CONTENT_RANGE.exec(value.trim()) : null;
	if (!match?.groups) return undefined;
	return {
		start: Number(match.groups.start),
		end: Number(match.groups.end),
		total: match.groups.total === "*" ? undefined : Number(match.groups.total),
	};
}

function fsErrorCode(error: unknown): string | undefined {
	return error instanceof Error && "code" in error && typeof error.code === "string"
		? error.code
		: undefined;
}

async function statOrUndefined(filePath: string): Promise<Stats | undefined> {
	try {
		return await stat(filePath);
	} catch (error) {
		if (fsErrorCode(error) === "ENOENT") return undefined;
		throw error;
	}
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

/** Per-host concurrency gate whose queued waiters leave immediately when aborted. */
class HostLimiter {
	readonly #concurrency: number;
	#active = 0;
	readonly #queue: Array<{
		readonly grant: () => void;
		readonly cancel: () => void;
	}> = [];

	constructor(concurrency: number) {
		this.#concurrency = Math.max(1, concurrency);
	}

	async run<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
		signal.throwIfAborted();
		if (this.#active >= this.#concurrency) {
			await this.#wait(signal);
		} else {
			this.#active += 1;
		}
		try {
			signal.throwIfAborted();
			return await fn();
		} finally {
			this.#release();
		}
	}

	#wait(signal: AbortSignal): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const entry = {
				grant: () => {
					signal.removeEventListener("abort", onAbort);
					resolve();
				},
				cancel: () => {
					signal.removeEventListener("abort", onAbort);
					reject(signal.reason);
				},
			};
			const onAbort = () => {
				const index = this.#queue.indexOf(entry);
				if (index >= 0) this.#queue.splice(index, 1);
				entry.cancel();
			};
			this.#queue.push(entry);
			signal.addEventListener("abort", onAbort, { once: true });
		});
	}

	#release(): void {
		const next = this.#queue.shift();
		if (next) {
			next.grant();
			return;
		}
		this.#active -= 1;
	}
}

interface DownloadRecord {
	state: ModelDownload;
	readonly controller: AbortController;
	artifact: CatalogDownloadArtifact;
	/** A partial file, promoted file, or multi-file download's folder to remove when cleanup applies. */
	cleanupPath: string | undefined;
	cleanupRecursive: boolean;
	userCancelled: boolean;
	committing: boolean;
	task: Promise<void> | undefined;
}

interface TransferWorker {
	/** Stops this worker alone, when another one takes over the whole file. */
	readonly controller: AbortController;
	done: Promise<void>;
}

/** One file's transfer in flight: its parts, the workers fetching them, and what they share. */
interface FileTransfer {
	readonly record: DownloadRecord;
	readonly file: PlannedFile;
	readonly handle: FileHandle;
	/** Aborted when the job is, or when one part fails for good. */
	readonly signal: AbortSignal;
	readonly abort: () => void;
	readonly workers: TransferWorker[];
	readonly taken: Set<DownloadPart>;
	parts: DownloadPart[];
	url: string;
	/** Counts URL renewals, so a part knows whether the URL it was refused with is still current. */
	urlVersion: number;
	urlRenewal: Promise<void> | undefined;
	consecutiveUrlRenewals: number;
	/** Set once the server ignored `Range` and one worker took the whole file. */
	singleStream: boolean;
	failure: { readonly error: unknown } | undefined;
	headersClassified: () => void;
	readonly reportProgress: () => void;
	readonly saveSidecar: () => Promise<void>;
	readonly requestSidecarSave: () => void;
}

/** One worker's progress through the part it holds. */
interface PartRun {
	part: DownloadPart;
	/** The most bytes this part has held; an attempt that does not pass it made no progress. */
	highWater: number;
	failures: number;
	rangeResets: number;
}

function keyFor(identity: ModelDownloadIdentity): string {
	return `${identity.source ?? ""}\u0000${identity.modelId}\u0000${identity.quantizationId}`;
}

/** The file name identity of an artifact, kept from before catalogs were keyed by source. */
function legacyKeyFor(artifact: CatalogDownloadArtifact): string {
	return `${artifact.modelId}\u0000${artifact.quantizationId}`;
}

function truncateUtf8(value: string, maxBytes: number): string {
	let result = "";
	let bytes = 0;
	for (const character of value) {
		const characterBytes = Buffer.byteLength(character);
		if (bytes + characterBytes > maxBytes) break;
		result += character;
		bytes += characterBytes;
	}
	return result;
}

function safeFileComponent(value: string, fallback: string, maxBytes: number): string {
	const safe = value
		.normalize("NFKC")
		.replace(/[<>:"/\\|?*\p{Cc}]/gu, "-")
		.replace(/\s+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^[. -]+|[. -]+$/g, "");
	return truncateUtf8(safe, maxBytes) || fallback;
}

interface PlannedFile {
	readonly role: "main" | ModelCatalogFile["role"];
	readonly file: ModelCatalogFile | undefined;
	readonly destination: string;
	readonly sizeBytes: number;
	readonly sha256: string;
}

interface DownloadPlan {
	/** The folder holding every file of a multi-file artifact; single files sit in the models folder. */
	readonly folder: string | undefined;
	readonly main: PlannedFile;
	readonly files: readonly PlannedFile[];
}

/**
 * Where an artifact's files go. A single file keeps origin's flat
 * `<model>_<quantization>_<id>.gguf` name; an artifact with extra files gets
 * its own folder in which every file keeps its catalog name, so llama.cpp
 * finds a split model's remaining shards next to the first.
 */
function planFor(modelsDir: string, artifact: CatalogDownloadArtifact): DownloadPlan {
	const model = safeFileComponent(artifact.modelName, "model", 96);
	const quantization = safeFileComponent(artifact.quantization, "quantized", 64);
	const identity = createHash("sha256").update(legacyKeyFor(artifact)).digest("hex").slice(0, 16);
	const stem = `${model}_${quantization}_${identity}`;
	const mainFile = { sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 };
	const extraFiles = artifact.files ?? [];
	if (extraFiles.length === 0) {
		return {
			folder: undefined,
			main: {
				role: "main",
				file: undefined,
				destination: path.join(modelsDir, `${stem}.gguf`),
				...mainFile,
			},
			files: [],
		};
	}
	const folder = path.join(modelsDir, stem);
	return {
		folder,
		main: {
			role: "main",
			file: undefined,
			destination: path.join(folder, artifact.fileName ?? "model.gguf"),
			...mainFile,
		},
		files: extraFiles.map((file) => ({
			role: file.role,
			file,
			destination: path.join(folder, file.name),
			sizeBytes: file.sizeBytes,
			sha256: file.sha256,
		})),
	};
}

function totalBytes(artifact: CatalogDownloadArtifact): number {
	return (artifact.files ?? []).reduce((total, file) => total + file.sizeBytes, artifact.sizeBytes);
}

async function sha256File(
	filePath: string,
	signal: AbortSignal,
	onBytes?: (bytes: number) => void,
): Promise<string> {
	const hash = createHash("sha256");
	const handle = await open(filePath, "r");
	try {
		const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
		let position = 0;
		while (true) {
			signal.throwIfAborted();
			const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, position);
			if (bytesRead === 0) break;
			hash.update(buffer.subarray(0, bytesRead));
			position += bytesRead;
			onBytes?.(position);
		}
	} finally {
		await handle.close();
	}
	signal.throwIfAborted();
	return hash.digest("hex");
}

async function hasGgufHeader(filePath: string): Promise<boolean> {
	const file = await open(filePath, "r");
	try {
		const header = Buffer.alloc(4);
		const { bytesRead } = await file.read(header, 0, header.length, 0);
		return bytesRead === header.length && header.toString("ascii") === "GGUF";
	} finally {
		await file.close();
	}
}

async function isCurrentFile(
	filePath: string,
	expected: { readonly sizeBytes: number; readonly sha256: string },
	signal: AbortSignal,
): Promise<boolean> {
	try {
		const details = await stat(filePath);
		if (!details.isFile() || details.size !== expected.sizeBytes) return false;
		if ((await sha256File(filePath, signal)) !== expected.sha256) return false;
		return hasGgufHeader(filePath);
	} catch (error) {
		if (signal.aborted) throw error;
		return false;
	}
}

function readWithTimeout(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	idleTimeoutMs: number,
	signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
	return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			const failure = new DownloadError(
				"network",
				"The model download was interrupted. Try again to resume.",
				{ transient: true },
			);
			void reader.cancel(failure).catch(() => undefined);
			reject(failure);
		}, idleTimeoutMs);

		reader.read().then(
			(result) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(result);
			},
			(error: unknown) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (signal.aborted) {
					reject(error);
					return;
				}
				if (classifyFileSystemError(error) === "diskFull") {
					reject(error);
					return;
				}
				reject(
					isDownloadError(error)
						? error
						: new DownloadError(
								"network",
								"The model download was interrupted. Try again to resume.",
								{ transient: true, cause: error },
							),
				);
			},
		);
	});
}

async function* trackDownload(
	source: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	startOffset: number,
	maxBytes: number,
	idleTimeoutMs: number,
): AsyncGenerator<Uint8Array> {
	const reader = source.getReader();
	let writtenBytes = startOffset;
	let finished = false;
	const cancelReader = () => {
		void reader.cancel(signal.reason).catch(() => undefined);
	};
	signal.addEventListener("abort", cancelReader, { once: true });
	try {
		while (true) {
			signal.throwIfAborted();
			const { done, value } = await readWithTimeout(reader, idleTimeoutMs, signal);
			if (done) {
				finished = true;
				return;
			}
			const bytes = Buffer.from(value);
			writtenBytes += bytes.byteLength;
			if (writtenBytes > maxBytes) {
				const failure = new DownloadError(
					"integrity",
					"The downloaded model failed its integrity check.",
				);
				void reader.cancel(failure).catch(() => undefined);
				throw failure;
			}
			yield bytes;
		}
	} finally {
		signal.removeEventListener("abort", cancelReader);
		// A consumer that stops early (a failed write) must not leave the response open.
		if (!finished) void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

function classifyFileSystemError(error: unknown): "diskFull" | "filesInUse" | "storage" {
	switch (fsErrorCode(error)) {
		case "ENOSPC":
		case "EDQUOT":
			return "diskFull";
		case "EBUSY":
		case "EPERM":
		case "EACCES":
			return "filesInUse";
		default:
			return "storage";
	}
}

function fileSystemErrorMessage(code: "diskFull" | "filesInUse" | "storage"): string {
	switch (code) {
		case "diskFull":
			return "There is not enough disk space to download this model.";
		case "filesInUse":
			return "Some model files are in use. Close other apps using this model and try again.";
		case "storage":
			return "The model could not be written to disk. Check available storage and try again.";
	}
}

function fileSystemDownloadError(error: unknown): DownloadError {
	const code = classifyFileSystemError(error);
	return new DownloadError(code, fileSystemErrorMessage(code), { cause: error });
}

function failureMessage(error: unknown): string {
	if (isDownloadError(error)) return error.userMessage;
	const code = classifyFileSystemError(error);
	if (code === "diskFull" || code === "filesInUse") {
		return fileSystemErrorMessage(code);
	}
	return "The model could not be downloaded.";
}

function shouldDiscardPartialForError(record: DownloadRecord, error: unknown): boolean {
	return (
		record.userCancelled ||
		classifyFileSystemError(error) === "diskFull" ||
		(isDownloadError(error) &&
			(error.code === "integrity" || error.code === "identityChanged" || error.code === "diskFull"))
	);
}

function isActiveDownloadStatus(status: ModelDownload["status"]): boolean {
	return status === "downloading" || status === "verifying" || status === "cancelling";
}

function isCancelableDownloadStatus(status: ModelDownload["status"]): boolean {
	return status === "downloading" || status === "verifying";
}

/**
 * Owns catalog download jobs for one local-inference plugin lifetime. Jobs are
 * keyed by catalog model and quantization so identical starts share work while
 * distinct artifacts download concurrently; an artifact's files go one at a time.
 *
 * A file is split into parts (see `planParts`) that workers fetch as byte
 * ranges and write at their offsets into one `<dest>.part`, pre-sized to the
 * full length. Its size therefore says nothing about progress: the part list,
 * held in memory and snapshotted to the `.part.json` sidecar, is the only
 * record of which bytes are present. The sidecar also carries the artifact
 * identity and the part boundaries, so a resume never re-plans. It may lag the
 * data (those bytes are fetched again) and only an OS crash can leave it
 * ahead, which the final hash catches.
 *
 * Every request holds a slot of its download host's limiter, shared by all
 * jobs, from just before `fetch` until its body ends; backoff and URL renewal
 * happen outside the slot. Each part retries on its own (connect and idle
 * timeouts, transient HTTP and network failures, with a no-progress budget and
 * exponential backoff); a `401`/`403` renews the signed URL once for all parts.
 * The first request runs alone until its headers show whether the server
 * honors `Range`; if not, that response is written as the whole file.
 *
 * When a part fails for good the others are aborted and awaited before
 * anything is saved, closed or removed, so nothing writes to a file that is
 * being cleaned up. Partials survive failures, shutdown and restarts; explicit
 * user cancellation, integrity and identity mismatches, and attempts that
 * received nothing discard them. The manager alone writes the models
 * directory, verifies full-file SHA-256 and GGUF headers, promotes partials
 * with rename retries, and decides terminal state.
 */
export class ModelDownloadManager {
	readonly #options: ModelDownloadManagerOptions;
	readonly #records = new Map<string, DownloadRecord>();
	readonly #hostLimits = new Map<string, HostLimiter>();
	#disposed = false;

	constructor(options: ModelDownloadManagerOptions) {
		this.#options = options;
	}

	async initialize(): Promise<void> {
		await mkdir(this.#options.modelsDir, { recursive: true });
		const now = Date.now();
		const sweepPartials = async (folder: string, depth: number): Promise<void> => {
			const entries = await readdir(folder, { withFileTypes: true });
			await Promise.all(
				entries.map(async (entry) => {
					const entryPath = path.join(folder, entry.name);
					if (entry.isFile() && entry.name.endsWith(".part")) {
						const sidecarPath = `${entryPath}.json`;
						const [sidecar, partialStat] = await Promise.all([
							readSidecar(sidecarPath),
							statOrUndefined(entryPath).catch(() => undefined),
						]);
						const expired = !partialStat || now - partialStat.mtimeMs > PARTIAL_RETENTION_MS;
						if (!sidecar || expired) {
							await Promise.all([rm(entryPath, { force: true }), rm(sidecarPath, { force: true })]);
						}
					} else if (entry.isFile() && entry.name.endsWith(sidecarTempPath(".part.json"))) {
						await rm(entryPath, { force: true });
					} else if (entry.isFile() && entry.name.endsWith(".part.json")) {
						const partialPath = entryPath.slice(0, -".json".length);
						const partialStat = await statOrUndefined(partialPath).catch(() => undefined);
						if (!partialStat?.isFile()) {
							await rm(entryPath, { force: true });
						}
					} else if (entry.isDirectory() && depth > 0) {
						await sweepPartials(entryPath, depth - 1);
					}
				}),
			);
		};
		await sweepPartials(this.#options.modelsDir, 1);
	}

	list(): ModelDownload[] {
		return [...this.#records.values()].map((record) => structuredClone(record.state));
	}

	async start(identity: ModelDownloadIdentity): Promise<ModelDownload> {
		if (this.#disposed) throw new Error("Model downloads are unavailable while shutting down.");
		const key = keyFor(identity);
		const current = this.#records.get(key);
		if (current && isActiveDownloadStatus(current.state.status)) {
			return structuredClone(current.state);
		}

		const artifact = await this.#options.resolveArtifact(identity);
		if (this.#disposed) throw new Error("Model downloads are unavailable while shutting down.");
		const afterResolve = this.#records.get(key);
		if (afterResolve && isActiveDownloadStatus(afterResolve.state.status)) {
			return structuredClone(afterResolve.state);
		}

		const record: DownloadRecord = {
			state: {
				...(identity.source === undefined ? {} : { source: identity.source }),
				modelId: artifact.modelId,
				quantizationId: artifact.quantizationId,
				name: artifact.modelName,
				publisher: artifact.publisher,
				quantization: artifact.quantization,
				status: "downloading",
				transferredBytes: 0,
				totalBytes: totalBytes(artifact),
				percentage: 0,
			},
			controller: new AbortController(),
			artifact,
			cleanupPath: undefined,
			cleanupRecursive: false,
			userCancelled: false,
			committing: false,
			task: undefined,
		};
		this.#records.set(key, record);
		this.#emit(record);
		record.task = this.#run(record);
		return structuredClone(record.state);
	}

	cancel(identity: ModelDownloadIdentity): ModelDownload {
		const record = this.#records.get(keyFor(identity));
		if (!record) throw new Error("No matching model download is active.");
		if (!isCancelableDownloadStatus(record.state.status) || record.committing) {
			return structuredClone(record.state);
		}
		record.userCancelled = true;
		record.state = { ...record.state, status: "cancelling" };
		this.#emit(record);
		record.controller.abort();
		return structuredClone(record.state);
	}

	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		for (const record of this.#records.values()) {
			if (!isCancelableDownloadStatus(record.state.status) || record.committing) continue;
			record.state = { ...record.state, status: "cancelling" };
			record.controller.abort();
		}
		await Promise.allSettled(
			[...this.#records.values()].flatMap((record) => (record.task ? [record.task] : [])),
		);
	}

	async #run(record: DownloadRecord): Promise<void> {
		try {
			await this.#download(record);
		} catch (error) {
			if (await this.#shouldCleanup(record, error)) {
				await this.#removePartial(record);
			}
			if (record.controller.signal.aborted || record.state.status === "cancelling") {
				record.state = { ...record.state, status: "cancelled" };
				this.#emit(record);
				return;
			}
			const message = failureMessage(error);
			this.#options.logger.error(
				`Catalog model download failed for ${record.artifact.modelId}/${record.artifact.quantizationId}: ${message}`,
			);
			record.state = { ...record.state, status: "failed", error: message };
			this.#emit(record);
		}
	}

	async #shouldCleanup(record: DownloadRecord, error: unknown): Promise<boolean> {
		if (!record.cleanupPath) return false;
		if (record.committing || shouldDiscardPartialForError(record, error)) return true;
		if (!record.cleanupRecursive && record.cleanupPath.endsWith(".part")) {
			const partialStat = await statOrUndefined(record.cleanupPath).catch(() => undefined);
			return !partialStat || partialStat.size === 0;
		}
		return false;
	}

	async #download(record: DownloadRecord): Promise<void> {
		const { artifact } = record;
		const { signal } = record.controller;
		await mkdir(this.#options.modelsDir, { recursive: true });
		const plan = planFor(this.#options.modelsDir, artifact);
		const planned = [plan.main, ...plan.files];

		const current = await Promise.all(
			planned.map((file) => isCurrentFile(file.destination, file, signal)),
		);
		signal.throwIfAborted();
		if (current.every(Boolean)) {
			record.committing = true;
			const added = await this.#register(record, plan);
			this.#complete(record, added.id);
			return;
		}

		if (plan.folder) {
			await mkdir(plan.folder, { recursive: true });
			// A folder this job created is removed whole if it fails; a folder of
			// verified files left by an earlier run keeps them for the next try.
			record.cleanupPath = current.some(Boolean) ? undefined : plan.folder;
			record.cleanupRecursive = record.cleanupPath !== undefined;
		}
		let completedBytes = 0;
		for (const [index, file] of planned.entries()) {
			if (current[index]) {
				completedBytes += file.sizeBytes;
				this.#progress(record, "downloading", completedBytes);
				continue;
			}
			const before = completedBytes;
			await this.#downloadFile(
				record,
				file,
				(transferred) => this.#progress(record, "downloading", before + transferred),
				(verified) => this.#progress(record, "verifying", before + verified),
			);
			completedBytes += file.sizeBytes;
		}
		signal.throwIfAborted();
		record.committing = true;
		if (!plan.folder) record.cleanupPath = plan.main.destination;
		const added = await this.#register(record, plan);
		record.cleanupPath = undefined;
		record.cleanupRecursive = false;
		this.#complete(record, added.id);
	}

	/** Downloads one file to `<destination>.part`, verifies it, then moves it into place. */
	async #downloadFile(
		record: DownloadRecord,
		file: PlannedFile,
		onProgress: (transferredBytes: number) => void,
		onVerifyProgress: (verifiedBytes: number) => void,
	): Promise<void> {
		const { signal } = record.controller;
		const partialPath = `${file.destination}.part`;
		const sidecarPath = `${partialPath}.json`;
		if (!record.cleanupRecursive) record.cleanupPath = partialPath;
		await rm(file.destination, { force: true });
		signal.throwIfAborted();

		await this.#transferFile(record, file, partialPath, sidecarPath, onProgress);

		onVerifyProgress(0);
		const digest = await sha256File(partialPath, signal, onVerifyProgress);
		if (digest !== file.sha256) {
			await discardPartial(partialPath, sidecarPath);
			throw new DownloadError("integrity", "The downloaded model failed its integrity check.");
		}
		if (!(await hasGgufHeader(partialPath))) {
			await discardPartial(partialPath, sidecarPath);
			throw new DownloadError("integrity", "The downloaded file is not a valid GGUF model.");
		}
		signal.throwIfAborted();
		await this.#place(partialPath, file.destination, signal);
		if (!record.cleanupRecursive) record.cleanupPath = file.destination;
		await rm(sidecarPath, { force: true });
	}

	/** Brings every byte of one file into its partial, resuming from the sidecar when it matches. */
	async #transferFile(
		record: DownloadRecord,
		file: PlannedFile,
		partialPath: string,
		sidecarPath: string,
		onProgress: (transferredBytes: number) => void,
	): Promise<void> {
		const { artifact } = record;
		const jobSignal = record.controller.signal;
		const identity = {
			modelId: artifact.modelId,
			quantizationId: artifact.quantizationId,
			totalBytes: file.sizeBytes,
			sha256: file.sha256,
		};
		const [existing, partialStat] = await Promise.all([
			readSidecar(sidecarPath),
			statOrUndefined(partialPath),
		]);
		const resumed =
			existing !== undefined &&
			partialStat?.isFile() === true &&
			partialStat.size === file.sizeBytes &&
			existing.modelId === identity.modelId &&
			existing.quantizationId === identity.quantizationId &&
			existing.totalBytes === identity.totalBytes &&
			existing.sha256 === identity.sha256
				? existing
				: undefined;
		if (!resumed) await discardPartial(partialPath, sidecarPath);
		const handle = await open(partialPath, resumed ? "r+" : "w+");

		const fileController = new AbortController();
		const snapshot = (): PartialSidecar => ({
			...identity,
			parts: transfer.parts.map(({ start, end, completed }) => ({ start, end, completed })),
		});
		let saving: Promise<void> | undefined;
		let saveAgain = false;
		const saveSidecar = (): Promise<void> => {
			if (saving) {
				saveAgain = true;
				return saving;
			}
			saving = (async () => {
				try {
					do {
						saveAgain = false;
						await writeSidecar(sidecarPath, snapshot());
					} while (saveAgain);
				} finally {
					saving = undefined;
				}
			})();
			return saving;
		};
		const warnSaveFailed = (error: unknown) => {
			this.#options.logger.warn(`Could not save download progress for ${artifact.modelId}.`, error);
		};
		const requestSidecarSave = () => {
			void saveSidecar().catch(warnSaveFailed);
		};
		const saveIntervalMs = this.#options.sidecarSaveIntervalMs ?? SIDECAR_SAVE_INTERVAL_MS;
		let lastSaveAt = Date.now();
		const transfer: FileTransfer = {
			record,
			file,
			handle,
			signal: AbortSignal.any([jobSignal, fileController.signal]),
			abort: () => fileController.abort(),
			workers: [],
			taken: new Set(),
			parts: resumed
				? resumed.parts.map((part) => ({ ...part }))
				: planParts(file.sizeBytes, {
						targetParts: DOWNLOAD_TARGET_PARTS,
						minPartBytes: this.#options.minPartBytes ?? DOWNLOAD_MIN_PART_BYTES,
						maxPartBytes: this.#options.maxPartBytes ?? DOWNLOAD_MAX_PART_BYTES,
					}),
			url: "",
			urlVersion: 0,
			urlRenewal: undefined,
			consecutiveUrlRenewals: 0,
			singleStream: false,
			failure: undefined,
			headersClassified: () => undefined,
			reportProgress: () => {
				onProgress(completedBytes(transfer.parts));
				const now = Date.now();
				if (now - lastSaveAt >= saveIntervalMs) {
					lastSaveAt = now;
					requestSidecarSave();
				}
			},
			saveSidecar,
			requestSidecarSave,
		};

		let discard = false;
		try {
			if (resumed) {
				const alreadyHere = completedBytes(transfer.parts);
				if (alreadyHere > 0) onProgress(alreadyHere);
			} else {
				await this.#markSparse(partialPath);
				await handle.truncate(file.sizeBytes);
				await saveSidecar();
			}
			if (transfer.parts.some(isIncomplete)) {
				transfer.url = await this.#options.resolveDownloadUrl(artifact, jobSignal, file.file);
				jobSignal.throwIfAborted();
				await this.#runWorkers(transfer);
			}
		} catch (error) {
			discard = shouldDiscardPartialForError(record, error);
			throw error;
		} finally {
			// Nothing may be saved, closed or removed while a part can still write.
			await Promise.allSettled(transfer.workers.map((worker) => worker.done));
			await saving?.catch(() => undefined);
			const keep = !discard && !record.userCancelled && completedBytes(transfer.parts) > 0;
			if (keep) await saveSidecar().catch(warnSaveFailed);
			await handle.close().catch((error: unknown) => {
				this.#options.logger.warn(`Could not close ${path.basename(partialPath)}.`, error);
			});
			if (!keep) await discardPartial(partialPath, sidecarPath);
		}
	}

	async #markSparse(partialPath: string): Promise<void> {
		try {
			await (this.#options.markSparse ?? markSparseOnWindows)(partialPath);
		} catch (error) {
			this.#options.logger.warn(
				`Could not mark ${path.basename(partialPath)} as sparse; the download may pause while the file is zero-filled.`,
				error,
			);
		}
	}

	/** Fetches every incomplete part, the first one alone until the server's handling of `Range` is known. */
	async #runWorkers(transfer: FileTransfer): Promise<void> {
		const probed = new Promise<void>((resolve) => {
			transfer.headersClassified = resolve;
		});
		const first = this.#startWorker(transfer);
		await Promise.race([probed, first.done.catch(() => undefined)]);
		if (!transfer.failure && !transfer.singleStream && !transfer.signal.aborted) {
			const waiting = transfer.parts.filter(
				(part) => isIncomplete(part) && !transfer.taken.has(part),
			).length;
			const connections = this.#options.maxConnectionsPerHost ?? DOWNLOAD_MAX_CONNECTIONS_PER_HOST;
			for (let extra = 0; extra < Math.min(connections - 1, waiting); extra += 1) {
				this.#startWorker(transfer);
			}
		}
		await Promise.allSettled(transfer.workers.map((worker) => worker.done));
		if (transfer.failure) throw transfer.failure.error;
		transfer.signal.throwIfAborted();
	}

	#startWorker(transfer: FileTransfer): TransferWorker {
		const controller = new AbortController();
		const signal = AbortSignal.any([transfer.signal, controller.signal]);
		const takePart = (): DownloadPart | undefined => {
			const part = transfer.parts.find(
				(candidate) => isIncomplete(candidate) && !transfer.taken.has(candidate),
			);
			if (part) transfer.taken.add(part);
			return part;
		};
		const worker: TransferWorker = { controller, done: Promise.resolve() };
		worker.done = (async () => {
			try {
				for (let part = takePart(); part; part = takePart()) {
					// Each worker pulls one part at a time so concurrency stays bounded
					// and concurrent downloads on the same host interleave.
					// react-doctor-disable-next-line react-doctor/async-await-in-loop
					await this.#runPart(transfer, worker, part, signal);
				}
			} catch (error) {
				const tookOverByAnother = controller.signal.aborted && !transfer.signal.aborted;
				if (tookOverByAnother) return;
				transfer.failure ??= { error };
				transfer.abort();
				throw error;
			} finally {
				transfer.headersClassified();
			}
		})();
		transfer.workers.push(worker);
		return worker;
	}

	/** Fetches one part to its end, retrying transient failures while it keeps making progress. */
	async #runPart(
		transfer: FileTransfer,
		worker: TransferWorker,
		part: DownloadPart,
		signal: AbortSignal,
	): Promise<void> {
		const run: PartRun = { part, highWater: part.completed, failures: 0, rangeResets: 0 };
		while (isIncomplete(run.part)) {
			try {
				const outcome = await this.#limitFor(transfer.url).run(signal, () =>
					this.#attemptPart(transfer, worker, run, signal),
				);
				if (outcome.expiredUrlVersion !== undefined) {
					await this.#renewUrl(transfer, outcome.expiredUrlVersion);
					signal.throwIfAborted();
				}
			} catch (error) {
				if (!isDownloadError(error) || !error.transient || signal.aborted) throw error;
				if (run.part.completed > run.highWater) {
					run.highWater = run.part.completed;
					run.failures = 1;
				} else {
					run.failures += 1;
				}
				if (run.failures >= DOWNLOAD_MAX_TRANSFER_ATTEMPTS) throw error;
				const delayMs = transferRetryDelayMs(run.failures);
				this.#options.logger.info(
					`Model download from ${hostForLog(transfer.url)} interrupted at ${run.part.start + run.part.completed} of ${transfer.file.sizeBytes} bytes; retrying (${run.failures}/${DOWNLOAD_MAX_TRANSFER_ATTEMPTS - 1}) in ${delayMs} ms`,
				);
				await (this.#options.retryDelay ?? abortableSleep)(delayMs, signal);
				signal.throwIfAborted();
			}
		}
		transfer.requestSidecarSave();
	}

	/**
	 * One request for the rest of a part, written as far as its body goes.
	 * Returns without error when the caller should simply ask again: the part
	 * is done, the body covered a shorter window, the part was reset, or the
	 * URL has expired (reported as the version that was refused).
	 */
	async #attemptPart(
		transfer: FileTransfer,
		worker: TransferWorker,
		run: PartRun,
		signal: AbortSignal,
	): Promise<{ readonly expiredUrlVersion?: number }> {
		signal.throwIfAborted();
		const { file, handle } = transfer;
		const { part } = run;
		const offset = part.start + part.completed;
		const isLastPart = part.end === file.sizeBytes;
		const ranged = offset > 0 || !isLastPart;
		const headers: Record<string, string> = { "Accept-Encoding": "identity" };
		if (ranged) headers.Range = `bytes=${offset}-${isLastPart ? "" : part.end - 1}`;
		const { url, urlVersion } = transfer;
		const response = await this.#connect(url, headers, signal);
		const discardBody = () => {
			void response.body?.cancel().catch(() => undefined);
		};

		if (response.status === 401 || response.status === 403) {
			discardBody();
			return { expiredUrlVersion: urlVersion };
		}
		if (response.status === 404) {
			discardBody();
			throw new DownloadError("notPublished", "This model file is not available right now.");
		}
		if (isTransientStatus(response.status)) {
			discardBody();
			throw new DownloadError(
				"network",
				"The model download was interrupted. Try again to resume.",
				{
					transient: true,
				},
			);
		}
		if (response.status === 416) {
			discardBody();
			const hadBytes = part.completed > 0;
			part.completed = 0;
			run.highWater = 0;
			transfer.reportProgress();
			if (!hadBytes || run.rangeResets >= 1) {
				throw new DownloadError("network", "The model file could not be downloaded.");
			}
			run.rangeResets += 1;
			return {};
		}

		const plan = planBody(response, {
			offset,
			partEnd: part.end,
			fileSize: file.sizeBytes,
			ranged,
		});
		if (plan.kind === "identityChanged") {
			discardBody();
			this.#options.logger.warn(
				`Model download from ${hostForLog(url)} returned unexpected ${plan.detail} at offset ${offset} of ${file.sizeBytes}`,
			);
			throw new DownloadError(
				"identityChanged",
				"The model was updated on the server. Try again to download the latest files.",
			);
		}
		if (plan.kind === "unexpected") {
			discardBody();
			this.#options.logger.warn(
				`Model download from ${hostForLog(url)} returned unexpected HTTP ${response.status} at offset ${offset}`,
			);
			throw new DownloadError("network", "The model file could not be downloaded.");
		}
		if (!response.body) {
			throw new DownloadError("network", "The model file could not be downloaded.");
		}
		if (plan.kind === "whole" && ranged) {
			try {
				await this.#fallBackToSingleStream(transfer, worker, run);
			} catch (error) {
				discardBody();
				throw error;
			}
		}
		transfer.consecutiveUrlRenewals = 0;
		transfer.headersClassified();

		const target = run.part;
		const bodyEnd = plan.kind === "range" ? plan.end : target.end;
		let position = target.start + target.completed;
		const idleTimeoutMs = this.#options.idleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS;
		let pending: Uint8Array[] = [];
		let pendingBytes = 0;
		let writing: Promise<void> | undefined;
		let writeError: unknown;
		let failed = false;
		const startDrain = () => {
			if (writing) return;
			writing = (async () => {
				try {
					while (pending.length > 0 && !failed) {
						const batch = pending;
						pending = [];
						pendingBytes = 0;
						const written = await writevFully(handle, batch, position);
						position += written;
						target.completed = position - target.start;
						transfer.reportProgress();
					}
				} catch (error) {
					failed = true;
					writeError = error;
				} finally {
					writing = undefined;
				}
			})();
		};
		try {
			for await (const bytes of trackDownload(
				response.body,
				signal,
				position,
				bodyEnd,
				idleTimeoutMs,
			)) {
				if (failed) throw writeError;
				pending.push(bytes);
				pendingBytes += bytes.byteLength;
				startDrain();
				if (pendingBytes >= WRITE_BUFFER_BYTES && writing) {
					await writing;
					if (failed) throw writeError;
				}
			}
		} catch (error) {
			failed = true;
			throw error;
		} finally {
			if (writing) await writing;
		}
		if (failed) throw writeError;
		if (isIncomplete(target)) {
			if (position !== bodyEnd) {
				throw new DownloadError(
					"network",
					"The model download was interrupted. Try again to resume.",
					{ transient: true },
				);
			}
			// The server sent a shorter window than asked for, in full: carry on from its end.
			run.highWater = Math.max(run.highWater, target.completed);
			run.failures = 0;
		}
		return {};
	}

	async #connect(
		url: string,
		headers: Record<string, string>,
		signal: AbortSignal,
	): Promise<Response> {
		const connectController = new AbortController();
		const connectTimer = setTimeout(() => {
			connectController.abort();
		}, this.#options.connectTimeoutMs ?? DOWNLOAD_CONNECT_TIMEOUT_MS);
		try {
			return await this.#options.fetch(url, {
				redirect: "follow",
				headers,
				signal: AbortSignal.any([signal, connectController.signal]),
			});
		} catch (error) {
			if (signal.aborted) throw error;
			throw new DownloadError(
				"network",
				"The model download was interrupted. Try again to resume.",
				{
					transient: true,
					cause: error,
				},
			);
		} finally {
			clearTimeout(connectTimer);
		}
	}

	/**
	 * The server answered a ranged request with the file from its first byte.
	 * The calling worker keeps that response and takes the whole file; the
	 * others are stopped first, since their offsets no longer mean anything.
	 */
	async #fallBackToSingleStream(
		transfer: FileTransfer,
		worker: TransferWorker,
		run: PartRun,
	): Promise<void> {
		if (transfer.parts.length === 1) {
			run.part.completed = 0;
			transfer.reportProgress();
			return;
		}
		if (transfer.singleStream || worker.controller.signal.aborted) {
			worker.controller.signal.throwIfAborted();
			throw new Error("Single-stream fallback already in progress.");
		}
		transfer.singleStream = true;
		const others = transfer.workers.filter((other) => other !== worker);
		for (const other of others) other.controller.abort();
		await Promise.allSettled(others.map((other) => other.done));
		transfer.signal.throwIfAborted();
		const whole: DownloadPart = { start: 0, end: transfer.file.sizeBytes, completed: 0 };
		transfer.parts = [whole];
		transfer.taken.add(whole);
		run.part = whole;
		run.highWater = 0;
		run.failures = 0;
		run.rangeResets = 0;
		this.#options.logger.info(
			`Model download from ${hostForLog(transfer.url)} ignored Range; continuing as a single stream`,
		);
		await transfer.saveSidecar();
		transfer.reportProgress();
	}

	/** Replaces an expired signed URL once, however many parts were refused with it. */
	async #renewUrl(transfer: FileTransfer, expiredUrlVersion: number): Promise<void> {
		if (expiredUrlVersion !== transfer.urlVersion) return;
		const expired = (cause?: unknown) =>
			new DownloadError(
				"accessExpired",
				"The download link expired before the download finished. Try again to continue.",
				cause === undefined ? {} : { cause },
			);
		transfer.urlRenewal ??= (async () => {
			if (transfer.consecutiveUrlRenewals >= DOWNLOAD_MAX_URL_RENEWALS) throw expired();
			transfer.consecutiveUrlRenewals += 1;
			try {
				transfer.url = await this.#options.resolveDownloadUrl(
					transfer.record.artifact,
					transfer.signal,
					transfer.file.file,
				);
			} catch (error) {
				if (transfer.signal.aborted) throw error;
				throw expired(error);
			}
			transfer.urlVersion += 1;
		})().finally(() => {
			transfer.urlRenewal = undefined;
		});
		await transfer.urlRenewal;
	}

	#limitFor(url: string): HostLimiter {
		const host = hostForLog(url);
		let limit = this.#hostLimits.get(host);
		if (!limit) {
			limit = new HostLimiter(
				this.#options.maxConnectionsPerHost ?? DOWNLOAD_MAX_CONNECTIONS_PER_HOST,
			);
			this.#hostLimits.set(host, limit);
		}
		return limit;
	}

	async #place(partialPath: string, destination: string, signal: AbortSignal): Promise<void> {
		const renameFile = this.#options.rename ?? rename;
		const retryDelayMs = this.#options.renameRetryDelayMs ?? PLACE_RENAME_RETRY_DELAY_MS;
		for (let attempt = 0; ; attempt += 1) {
			try {
				await renameFile(partialPath, destination);
				return;
			} catch (error) {
				const retryable = classifyFileSystemError(error) === "filesInUse";
				if (!retryable || attempt >= PLACE_RENAME_RETRIES) {
					throw fileSystemDownloadError(error);
				}
				signal.throwIfAborted();
				await abortableSleep(retryDelayMs, signal);
				signal.throwIfAborted();
			}
		}
	}

	async #register(record: DownloadRecord, plan: DownloadPlan): Promise<LocalModel> {
		const { artifact } = record;
		const files = plan.files
			.filter((file) => file.role !== "shard")
			.map((file) => ({ role: file.role as ModelCatalogFile["role"], path: file.destination }));
		return this.#options.addModel({
			path: plan.main.destination,
			name: `${artifact.modelName} (${artifact.quantization})`,
			catalog: {
				modelId: artifact.modelId,
				quantizationId: artifact.quantizationId,
				publisher: artifact.publisher,
				...(artifact.source === undefined ? {} : { source: artifact.source }),
				...(artifact.contextWindowSize === undefined
					? {}
					: { contextWindowSize: artifact.contextWindowSize }),
				...(artifact.toolCalling === undefined ? {} : { toolCalling: artifact.toolCalling }),
				...(files.length > 0 ? { files } : {}),
			},
			managedFile: true,
			sizeBytes: totalBytes(artifact),
		});
	}

	#progress(
		record: DownloadRecord,
		status: "downloading" | "verifying",
		transferredBytes: number,
	): void {
		if (record.controller.signal.aborted || record.state.status === "cancelling") return;
		const boundedBytes = Math.min(transferredBytes, record.state.totalBytes);
		const percentage = Math.min(99, Math.floor((boundedBytes / record.state.totalBytes) * 100));
		const changed = status !== record.state.status || percentage !== record.state.percentage;
		record.state = { ...record.state, status, transferredBytes: boundedBytes, percentage };
		if (changed) this.#emit(record);
	}

	#complete(record: DownloadRecord, localModelId: string): void {
		record.state = {
			...record.state,
			status: "completed",
			transferredBytes: record.state.totalBytes,
			percentage: 100,
			localModelId,
		};
		this.#emit(record);
	}

	async #removePartial(record: DownloadRecord): Promise<void> {
		if (!record.cleanupPath) return;
		try {
			await rm(record.cleanupPath, { force: true, recursive: record.cleanupRecursive });
			if (!record.cleanupRecursive && record.cleanupPath.endsWith(".part")) {
				await rm(`${record.cleanupPath}.json`, { force: true });
			}
		} catch (error) {
			this.#options.logger.warn(
				`Could not clean up model download for ${record.artifact.modelId}.`,
				error,
			);
		}
		record.cleanupPath = undefined;
		record.cleanupRecursive = false;
	}

	#emit(record: DownloadRecord): void {
		this.#options.emit(structuredClone(record.state));
	}
}
