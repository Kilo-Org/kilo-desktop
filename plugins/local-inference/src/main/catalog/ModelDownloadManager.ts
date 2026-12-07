import { createHash } from "node:crypto";
import { createWriteStream, type Stats } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { KernelLogger } from "@kilo-desktop/kernel";

import type { LocalModel, ModelCatalogFile, ModelDownload } from "../../contracts";
import type { CatalogDownloadArtifact, ModelDownloadIdentity } from "./catalog-download";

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
}

const DOWNLOAD_CONNECT_TIMEOUT_MS = 30_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const DOWNLOAD_MAX_TRANSFER_ATTEMPTS = 8;
const DOWNLOAD_RETRY_BASE_DELAY_MS = 1_000;
const DOWNLOAD_RETRY_MAX_DELAY_MS = 30_000;
const DOWNLOAD_MAX_URL_RENEWALS = 2;
const HASH_CHUNK_BYTES = 1024 * 1024;
const PARTIAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PLACE_RENAME_RETRIES = 4;
const PLACE_RENAME_RETRY_DELAY_MS = 250;
const CONTENT_RANGE = /^bytes (?<start>\d+)-(?<end>\d+)\/(?<total>\d+|\*)$/;

interface PartialSidecar {
	readonly modelId: string;
	readonly quantizationId: string;
	readonly totalBytes: number;
	readonly sha256: string;
}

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

async function readSidecar(sidecarPath: string): Promise<PartialSidecar | undefined> {
	try {
		const raw: unknown = JSON.parse(await readFile(sidecarPath, "utf8"));
		if (!raw || typeof raw !== "object") return undefined;
		const record = raw as Partial<Record<keyof PartialSidecar, unknown>>;
		if (
			typeof record.modelId !== "string" ||
			typeof record.quantizationId !== "string" ||
			typeof record.totalBytes !== "number" ||
			typeof record.sha256 !== "string"
		) {
			return undefined;
		}
		return {
			modelId: record.modelId,
			quantizationId: record.quantizationId,
			totalBytes: record.totalBytes,
			sha256: record.sha256,
		};
	} catch {
		return undefined;
	}
}

async function writeSidecar(sidecarPath: string, sidecar: PartialSidecar): Promise<void> {
	await writeFile(sidecarPath, JSON.stringify(sidecar));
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
	onProgress: (writtenBytes: number) => void,
): AsyncGenerator<Uint8Array> {
	const reader = source.getReader();
	let writtenBytes = startOffset;
	const cancelReader = () => {
		void reader.cancel(signal.reason).catch(() => undefined);
	};
	signal.addEventListener("abort", cancelReader, { once: true });
	try {
		while (true) {
			signal.throwIfAborted();
			const { done, value } = await readWithTimeout(reader, idleTimeoutMs, signal);
			if (done) return;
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
			onProgress(writtenBytes);
			yield bytes;
		}
	} finally {
		signal.removeEventListener("abort", cancelReader);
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

function isActiveDownloadStatus(status: ModelDownload["status"]): boolean {
	return status === "downloading" || status === "verifying" || status === "cancelling";
}

function isCancelableDownloadStatus(status: ModelDownload["status"]): boolean {
	return status === "downloading" || status === "verifying";
}

/**
 * Owns catalog download jobs for one local-inference plugin lifetime. Jobs are
 * keyed by catalog model and quantization so identical starts share work while
 * distinct artifacts stream concurrently. Each file streams to `<dest>.part`
 * paired with a `.part.json` identity sidecar, resuming via `Range` across
 * connect/idle timeouts, transient HTTP/network failures (progress-reset
 * exponential backoff), signed-URL renewals (`401`/`403`), and app restarts;
 * explicit user cancellation and integrity/identity mismatches discard partials.
 * The manager alone writes the models directory, verifies full-file SHA-256 and
 * GGUF headers, promotes partials with rename retries, and decides terminal state.
 */
export class ModelDownloadManager {
	readonly #options: ModelDownloadManagerOptions;
	readonly #records = new Map<string, DownloadRecord>();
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
		if (record.userCancelled || record.committing) return true;
		if (
			classifyFileSystemError(error) === "diskFull" ||
			(isDownloadError(error) &&
				(error.code === "integrity" ||
					error.code === "identityChanged" ||
					error.code === "diskFull"))
		) {
			return true;
		}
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
			await this.#register(record, plan);
			this.#complete(record);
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
		await this.#register(record, plan);
		record.cleanupPath = undefined;
		record.cleanupRecursive = false;
		this.#complete(record);
	}

	/** Streams one file to `<destination>.part`, verifies it, then moves it into place. */
	async #downloadFile(
		record: DownloadRecord,
		file: PlannedFile,
		onProgress: (transferredBytes: number) => void,
		onVerifyProgress: (verifiedBytes: number) => void,
	): Promise<void> {
		const { artifact } = record;
		const { signal } = record.controller;
		const partialPath = `${file.destination}.part`;
		const sidecarPath = `${partialPath}.json`;
		const resetPartial = async () => {
			await Promise.all([rm(partialPath, { force: true }), rm(sidecarPath, { force: true })]);
		};
		if (!record.cleanupRecursive) record.cleanupPath = partialPath;
		await rm(file.destination, { force: true });
		signal.throwIfAborted();

		let offset = 0;
		const [existingSidecar, partialStat] = await Promise.all([
			readSidecar(sidecarPath),
			statOrUndefined(partialPath),
		]);
		if (
			partialStat?.isFile() &&
			partialStat.size <= file.sizeBytes &&
			existingSidecar &&
			existingSidecar.modelId === artifact.modelId &&
			existingSidecar.quantizationId === artifact.quantizationId &&
			existingSidecar.totalBytes === file.sizeBytes &&
			existingSidecar.sha256 === file.sha256
		) {
			offset = partialStat.size;
			if (offset > 0) onProgress(offset);
		} else {
			await Promise.all([
				rm(partialPath, { force: true }),
				writeSidecar(sidecarPath, {
					modelId: artifact.modelId,
					quantizationId: artifact.quantizationId,
					totalBytes: file.sizeBytes,
					sha256: file.sha256,
				}),
			]);
		}

		const connectTimeoutMs = this.#options.connectTimeoutMs ?? DOWNLOAD_CONNECT_TIMEOUT_MS;
		const idleTimeoutMs = this.#options.idleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS;
		let downloadUrl =
			offset < file.sizeBytes
				? await this.#options.resolveDownloadUrl(artifact, signal, file.file)
				: "";
		signal.throwIfAborted();

		let maxOffset = offset;
		let transientFailures = 0;
		let urlRenewals = 0;
		let rangeResets = 0;
		while (offset < file.sizeBytes) {
			try {
				const headers: Record<string, string> = { "Accept-Encoding": "identity" };
				if (offset > 0) {
					headers.Range = `bytes=${offset}-`;
				}
				const connectController = new AbortController();
				const connectSignal = AbortSignal.any([signal, connectController.signal]);
				const connectTimer = setTimeout(() => {
					connectController.abort();
				}, connectTimeoutMs);
				let response: Response;
				try {
					response = await this.#options.fetch(downloadUrl, {
						redirect: "follow",
						headers,
						signal: connectSignal,
					});
				} catch (error) {
					if (signal.aborted) throw error;
					throw new DownloadError(
						"network",
						"The model download was interrupted. Try again to resume.",
						{ transient: true, cause: error },
					);
				} finally {
					clearTimeout(connectTimer);
				}

				if (response.status === 401 || response.status === 403) {
					void response.body?.cancel().catch(() => undefined);
					if (urlRenewals >= DOWNLOAD_MAX_URL_RENEWALS) {
						throw new DownloadError(
							"accessExpired",
							"The download link expired before the download finished. Try again to continue.",
						);
					}
					urlRenewals += 1;
					try {
						downloadUrl = await this.#options.resolveDownloadUrl(artifact, signal, file.file);
					} catch (error) {
						if (signal.aborted) throw error;
						throw new DownloadError(
							"accessExpired",
							"The download link expired before the download finished. Try again to continue.",
							{ cause: error },
						);
					}
					signal.throwIfAborted();
					continue;
				}
				if (response.status === 404) {
					void response.body?.cancel().catch(() => undefined);
					throw new DownloadError("notPublished", "This model file is not available right now.");
				}
				if (isTransientStatus(response.status)) {
					void response.body?.cancel().catch(() => undefined);
					throw new DownloadError(
						"network",
						"The model download was interrupted. Try again to resume.",
						{ transient: true },
					);
				}

				if (response.status === 416) {
					void response.body?.cancel().catch(() => undefined);
					if (offset === 0 || rangeResets >= 1) {
						await resetPartial();
						throw new DownloadError("network", "The model file could not be downloaded.");
					}
					rangeResets += 1;
					await rm(partialPath, { force: true });
					offset = 0;
					maxOffset = 0;
					continue;
				}

				let writeFrom: number;
				let expectedEnd = file.sizeBytes;
				if (response.status === 206 && offset > 0) {
					const contentRange = response.headers.get("content-range");
					const range = parseContentRange(contentRange);
					if (
						!range ||
						range.start !== offset ||
						range.end < offset ||
						range.end >= file.sizeBytes ||
						(range.total !== undefined && range.total !== file.sizeBytes)
					) {
						void response.body?.cancel().catch(() => undefined);
						this.#options.logger.warn(
							`Model download from ${hostForLog(downloadUrl)} returned unexpected Content-Range (${contentRange ?? "none"}) at offset ${offset} of ${file.sizeBytes}`,
						);
						await resetPartial();
						throw new DownloadError(
							"identityChanged",
							"The model was updated on the server. Try again to download the latest files.",
						);
					}
					writeFrom = offset;
					expectedEnd = range.end + 1;
				} else if (response.status === 200) {
					const contentLength = response.headers.get("content-length");
					const parsedLength = contentLength === null ? undefined : Number(contentLength);
					const contentRange = parseContentRange(response.headers.get("content-range"));
					const validRangeOn200 =
						offset > 0 &&
						contentRange !== undefined &&
						contentRange.start === offset &&
						contentRange.end >= offset &&
						contentRange.end < file.sizeBytes &&
						(contentRange.total === undefined || contentRange.total === file.sizeBytes);
					if (validRangeOn200) {
						writeFrom = offset;
						expectedEnd = contentRange.end + 1;
					} else if (offset > 0 && parsedLength === file.sizeBytes - offset) {
						// Some proxies (including Anaconda's download endpoint) honor Range
						// requests by streaming the remaining tail bytes with HTTP 200.
						writeFrom = offset;
					} else if (parsedLength !== undefined && parsedLength !== file.sizeBytes) {
						void response.body?.cancel().catch(() => undefined);
						this.#options.logger.warn(
							`Model download from ${hostForLog(downloadUrl)} returned unexpected Content-Length (${contentLength}) at offset ${offset} for expected size ${file.sizeBytes}`,
						);
						await resetPartial();
						throw new DownloadError(
							"identityChanged",
							"The model was updated on the server. Try again to download the latest files.",
						);
					} else {
						writeFrom = 0;
					}
				} else {
					void response.body?.cancel().catch(() => undefined);
					this.#options.logger.warn(
						`Model download from ${hostForLog(downloadUrl)} returned unexpected HTTP ${response.status} at offset ${offset}`,
					);
					throw new DownloadError("network", "The model file could not be downloaded.");
				}

				if (!response.body) {
					throw new DownloadError("network", "The model file could not be downloaded.");
				}

				let writtenBytes = writeFrom;
				const source = Readable.from(
					trackDownload(response.body, signal, writeFrom, expectedEnd, idleTimeoutMs, (written) => {
						writtenBytes = written;
						onProgress(written);
					}),
				);
				await pipeline(
					source,
					createWriteStream(partialPath, { flags: writeFrom > 0 ? "a" : "w" }),
					{
						signal,
					},
				);
				offset = writtenBytes;
				if (offset === expectedEnd && offset < file.sizeBytes) {
					maxOffset = Math.max(maxOffset, offset);
					transientFailures = 0;
					continue;
				}
				if (offset < file.sizeBytes) {
					throw new DownloadError(
						"network",
						"The model download was interrupted. Try again to resume.",
						{ transient: true },
					);
				}
			} catch (error) {
				if (!isDownloadError(error) || !error.transient || signal.aborted) {
					throw error;
				}
				const onDisk = Math.min((await statOrUndefined(partialPath))?.size ?? 0, file.sizeBytes);
				offset = onDisk;
				if (onDisk > maxOffset) {
					maxOffset = onDisk;
					transientFailures = 1;
				} else {
					transientFailures += 1;
				}
				if (transientFailures >= DOWNLOAD_MAX_TRANSFER_ATTEMPTS) {
					throw error;
				}
				const delayMs = transferRetryDelayMs(transientFailures);
				this.#options.logger.info(
					`Model download from ${hostForLog(downloadUrl)} interrupted after ${onDisk} of ${file.sizeBytes} bytes; retrying (${transientFailures}/${DOWNLOAD_MAX_TRANSFER_ATTEMPTS - 1}) in ${delayMs} ms`,
				);
				await (this.#options.retryDelay ?? abortableSleep)(delayMs, signal);
				signal.throwIfAborted();
			}
		}

		const finalPartialStat = await statOrUndefined(partialPath);
		let digest: string | undefined;
		if (finalPartialStat?.isFile() && finalPartialStat.size === file.sizeBytes) {
			onVerifyProgress(0);
			digest = await sha256File(partialPath, signal, onVerifyProgress);
		}
		if (digest !== file.sha256) {
			await resetPartial();
			throw new DownloadError("integrity", "The downloaded model failed its integrity check.");
		}
		if (!(await hasGgufHeader(partialPath))) {
			await resetPartial();
			throw new DownloadError("integrity", "The downloaded file is not a valid GGUF model.");
		}
		signal.throwIfAborted();
		await this.#place(partialPath, file.destination, signal);
		if (!record.cleanupRecursive) record.cleanupPath = file.destination;
		await rm(sidecarPath, { force: true });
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

	async #register(record: DownloadRecord, plan: DownloadPlan): Promise<void> {
		const { artifact } = record;
		const files = plan.files
			.filter((file) => file.role !== "shard")
			.map((file) => ({ role: file.role as ModelCatalogFile["role"], path: file.destination }));
		await this.#options.addModel({
			path: plan.main.destination,
			name: `${artifact.modelName} (${artifact.quantization})`,
			catalog: {
				modelId: artifact.modelId,
				quantizationId: artifact.quantizationId,
				publisher: artifact.publisher,
				...(artifact.source === undefined ? {} : { source: artifact.source }),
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

	#complete(record: DownloadRecord): void {
		record.state = {
			...record.state,
			status: "completed",
			transferredBytes: record.state.totalBytes,
			percentage: 100,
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
