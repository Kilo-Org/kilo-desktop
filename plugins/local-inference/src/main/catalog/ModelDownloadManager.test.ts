import { createHash } from "node:crypto";
import {
	cp,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rename,
	rm,
	stat,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { LocalModel, ModelDownload } from "../../contracts";
import { ModelDownloadManager, type ModelDownloadManagerOptions } from "./ModelDownloadManager";
import type { CatalogDownloadArtifact } from "./catalog-download";

const roots: string[] = [];

const logger = {
	debug: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
};

function artifact(
	overrides: Partial<CatalogDownloadArtifact> = {},
	bytes: Uint8Array = Buffer.from("GGUF-model-data"),
): CatalogDownloadArtifact {
	return {
		modelId: "catalog-model",
		quantizationId: "catalog-model-q4",
		modelName: "Catalog Model",
		publisher: "google",
		quantization: "Q4_K_M",
		contextWindowSize: 32_768,
		sizeBytes: bytes.byteLength,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		...overrides,
	};
}

function artifactIdentitySuffix(entry: CatalogDownloadArtifact): string {
	return createHash("sha256")
		.update(`${entry.modelId}\u0000${entry.quantizationId}`)
		.digest("hex")
		.slice(0, 16);
}

async function setup(
	overrides: Partial<ModelDownloadManagerOptions> = {},
	artifacts: CatalogDownloadArtifact[] = [artifact()],
) {
	const root = await mkdtemp(path.join(tmpdir(), "model-download-manager-"));
	roots.push(root);
	const modelsDir = path.join(root, "models");
	const events: ModelDownload[] = [];
	const addModel = vi.fn(
		async (input: Parameters<ModelDownloadManagerOptions["addModel"]>[0]): Promise<LocalModel> => ({
			id: "downloaded-model",
			name: input.name,
			path: input.path,
			available: true,
			addedAt: 1,
			catalog: input.catalog,
		}),
	);
	const manager = new ModelDownloadManager({
		modelsDir,
		fetch: async () => new Response(Buffer.from("GGUF-model-data")),
		resolveArtifact: async (identity) => {
			const match = artifacts.find(
				(entry) =>
					entry.modelId === identity.modelId && entry.quantizationId === identity.quantizationId,
			);
			if (!match) throw new Error("missing artifact");
			return match;
		},
		resolveDownloadUrl: async () => "https://download.example.test/model.gguf",
		addModel,
		emit: (event) => events.push(event),
		logger,
		...overrides,
	});
	await manager.initialize();
	return { manager, root, modelsDir, events, addModel };
}

async function waitForStatus(manager: ModelDownloadManager, status: ModelDownload["status"]) {
	await vi.waitFor(
		() => {
			const downloads = manager.list();
			expect(
				downloads.some((entry) => entry.status === status),
				`Expected ${status}; current downloads: ${JSON.stringify(downloads)}`,
			).toBe(true);
		},
		{ timeout: 10_000 },
	);
}

const partIdentity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };

/** A 40-byte GGUF fixture; with 10-byte parts it downloads as four ranges. */
function partedBytes() {
	return Buffer.from("GGUF-0123-abcdefghi-ABCDEFGHI-9876543210");
}

const tenByteParts = { minPartBytes: 10, maxPartBytes: 10 };

interface RangeRequest {
	readonly index: number;
	readonly url: string;
	readonly range: string | null;
	readonly start: number;
	readonly end: number;
}

interface RangeServerOptions {
	/** Bodies wait for this before sending, so a test can observe requests in flight. */
	readonly gate?: Promise<void>;
	/** Answers a request itself; returning undefined serves the requested range. */
	readonly respond?: (
		request: RangeRequest,
	) => Response | undefined | Promise<Response | undefined>;
}

/** A fake `fetch` that serves byte ranges of `bytes` and records what was asked of it. */
function rangeServer(bytes: Buffer, options: RangeServerOptions = {}) {
	const requests: RangeRequest[] = [];
	const state = { inFlight: 0, maxInFlight: 0 };
	const serveRange = (start: number, end: number): Response => {
		state.inFlight += 1;
		state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
		let open = true;
		const finish = () => {
			if (open) state.inFlight -= 1;
			open = false;
		};
		return new Response(
			new ReadableStream<Uint8Array>({
				async start(controller) {
					await options.gate;
					if (!open) return;
					controller.enqueue(bytes.subarray(start, end));
					controller.close();
					finish();
				},
				cancel: finish,
			}),
			{
				status: 206,
				headers: { "content-range": `bytes ${start}-${end - 1}/${bytes.byteLength}` },
			},
		);
	};
	const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		const range = new Headers(init?.headers).get("range");
		const match = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
		const start = match ? Number(match[1]) : 0;
		const end = match?.[2] ? Number(match[2]) + 1 : bytes.byteLength;
		const request = { index: requests.length, url: String(url), range, start, end };
		requests.push(request);
		return (await options.respond?.(request)) ?? serveRange(start, end);
	});
	return { fetch, requests, state };
}

/** A ranged response that sends only the first `count` bytes of its range, then stays open or ends early. */
function shortRange(
	bytes: Buffer,
	request: RangeRequest,
	count: number,
	then: "hang" | "end",
): Response {
	return new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				if (count > 0) controller.enqueue(bytes.subarray(request.start, request.start + count));
				if (then === "end") controller.close();
			},
		}),
		{
			status: 206,
			headers: {
				"content-range": `bytes ${request.start}-${request.end - 1}/${bytes.byteLength}`,
			},
		},
	);
}

function otherArtifact(bytes: Buffer): CatalogDownloadArtifact {
	return artifact(
		{ modelId: "other-model", quantizationId: "other-model-q4", modelName: "Other Model" },
		bytes,
	);
}

const otherIdentity = { modelId: "other-model", quantizationId: "other-model-q4" };

function sortedRanges(requests: readonly RangeRequest[]): Array<string | null> {
	return requests.map((request) => request.range).toSorted();
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
	let resolve: () => void = () => undefined;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function placedPath(modelsDir: string, entry: CatalogDownloadArtifact): string {
	return path.join(modelsDir, `Catalog-Model_Q4_K_M_${artifactIdentitySuffix(entry)}.gguf`);
}

afterEach(async () => {
	vi.clearAllMocks();
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("ModelDownloadManager", () => {
	it("streams, verifies, promotes, and registers a catalog model", async () => {
		const bytes = Buffer.from("GGUF-model-data");
		const first = bytes.subarray(0, 5);
		const second = bytes.subarray(5);
		const { manager, modelsDir, events, addModel } = await setup({
			fetch: async () =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(first);
							controller.enqueue(second);
							controller.close();
						},
					}),
				),
		});

		await expect(
			manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" }),
		).resolves.toMatchObject({
			status: "downloading",
			percentage: 0,
			name: "Catalog Model",
			publisher: "google",
		});
		await waitForStatus(manager, "completed");

		const destination = path.join(
			modelsDir,
			`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`,
		);
		expect(await readFile(destination)).toEqual(bytes);
		expect(await readdir(modelsDir)).toEqual([
			`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`,
		]);
		expect(addModel).toHaveBeenCalledWith({
			path: destination,
			name: "Catalog Model (Q4_K_M)",
			catalog: {
				modelId: "catalog-model",
				quantizationId: "catalog-model-q4",
				publisher: "google",
				contextWindowSize: 32_768,
			},
			managedFile: true,
			sizeBytes: bytes.byteLength,
		});
		expect(events.map((event) => ({ status: event.status, percentage: event.percentage }))).toEqual(
			[
				{ status: "downloading", percentage: 0 },
				{ status: "downloading", percentage: 33 },
				{ status: "downloading", percentage: 99 },
				{ status: "verifying", percentage: 0 },
				{ status: "verifying", percentage: 99 },
				{ status: "completed", percentage: 100 },
			],
		);
	});

	it("saves the catalog's tool-calling capability with the registered model", async () => {
		const { manager, addModel } = await setup({}, [artifact({ toolCalling: false })]);

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "completed");

		expect(addModel).toHaveBeenCalledWith(
			expect.objectContaining({
				catalog: expect.objectContaining({ modelId: "catalog-model", toolCalling: false }),
			}),
		);
	});

	it("removes a promoted artifact when model registration fails", async () => {
		const addModel = vi.fn(async () => {
			throw new Error("Registry unavailable");
		});
		const { manager, modelsDir } = await setup({ addModel });

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "failed");

		expect(await readdir(modelsDir)).toEqual([]);
	});

	it("cancels signed-url resolution and removes the partial", async () => {
		const resolveDownloadUrl = vi.fn(
			async (_artifact: CatalogDownloadArtifact, signal: AbortSignal) =>
				new Promise<string>((_resolve, reject) => {
					signal.addEventListener("abort", () => reject(signal.reason), { once: true });
				}),
		);
		const { manager, modelsDir, events, addModel } = await setup({ resolveDownloadUrl });
		const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };
		await manager.start(identity);
		await vi.waitFor(() => expect(resolveDownloadUrl).toHaveBeenCalledOnce());

		expect(manager.cancel(identity)).toMatchObject({ status: "cancelling" });
		expect(manager.cancel(identity)).toMatchObject({ status: "cancelling" });
		await waitForStatus(manager, "cancelled");

		expect(events.slice(-2).map((event) => event.status)).toEqual(["cancelling", "cancelled"]);
		expect(await readdir(modelsDir)).toEqual([]);
		expect(addModel).not.toHaveBeenCalled();
	});

	it("does not let a late cancellation delete an artifact being registered", async () => {
		let finishRegistration: (() => void) | undefined;
		const addModel = vi.fn(
			(input: Parameters<ModelDownloadManagerOptions["addModel"]>[0]) =>
				new Promise<LocalModel>((resolve) => {
					finishRegistration = () =>
						resolve({
							id: "downloaded-model",
							name: input.name,
							path: input.path,
							available: true,
							addedAt: 1,
							catalog: input.catalog,
						});
				}),
		);
		const { manager, modelsDir } = await setup({ addModel });
		const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };

		await manager.start(identity);
		await vi.waitFor(() => expect(addModel).toHaveBeenCalledOnce());
		expect(manager.cancel(identity)).toMatchObject({ status: "verifying", percentage: 99 });
		finishRegistration?.();
		await waitForStatus(manager, "completed");

		expect(manager.cancel(identity)).toMatchObject({ status: "completed", percentage: 100 });
		expect(await readdir(modelsDir)).toEqual([
			`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`,
		]);
	});

	it("aborts an in-flight stream and restarts cancelled work from zero", async () => {
		let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							streamController = controller;
							controller.enqueue(Buffer.from("GGUF"));
						},
						cancel() {
							streamController = undefined;
						},
					}),
				),
			)
			.mockResolvedValueOnce(new Response(Buffer.from("GGUF-model-data")));
		const { manager, modelsDir, addModel } = await setup({ fetch });
		const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };
		await manager.start(identity);
		await vi.waitFor(() => expect(manager.list()[0]?.transferredBytes).toBe(4));

		manager.cancel(identity);
		await waitForStatus(manager, "cancelled");
		expect(streamController).toBeUndefined();
		expect(await readdir(modelsDir)).toEqual([]);

		await expect(manager.start(identity)).resolves.toMatchObject({ percentage: 0 });
		await waitForStatus(manager, "completed");
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(addModel).toHaveBeenCalledOnce();
	});

	it("deduplicates identical starts while allowing distinct artifacts in parallel", async () => {
		const secondBytes = Buffer.from("GGUF-second-model");
		const artifacts = [
			artifact(),
			artifact(
				{
					modelId: "second-model",
					quantizationId: "second-q8",
					modelName: "Second Model",
					quantization: "Q8_0",
				},
				secondBytes,
			),
		];
		const fetch = vi.fn(async (url: string | URL | Request) => {
			const bytes = String(url).includes("second") ? secondBytes : Buffer.from("GGUF-model-data");
			return new Response(bytes);
		});
		const { manager, addModel } = await setup(
			{
				fetch,
				resolveDownloadUrl: async (entry) => `https://download.example.test/${entry.modelId}.gguf`,
			},
			artifacts,
		);

		const firstIdentity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };
		await Promise.all([
			manager.start(firstIdentity),
			manager.start(firstIdentity),
			manager.start({ modelId: "second-model", quantizationId: "second-q8" }),
		]);
		await vi.waitFor(() => expect(addModel).toHaveBeenCalledTimes(2));

		expect(fetch).toHaveBeenCalledTimes(2);
		expect(manager.list().filter((entry) => entry.status === "completed")).toHaveLength(2);
	});

	it("keeps artifacts with identical display labels in separate files", async () => {
		const firstBytes = Buffer.from("GGUF-first-model");
		const secondBytes = Buffer.from("GGUF-second-model");
		const firstArtifact = artifact({}, firstBytes);
		const secondArtifact = artifact(
			{
				modelId: "second-model",
				quantizationId: "second-model-q4",
			},
			secondBytes,
		);
		const { manager, addModel } = await setup(
			{
				fetch: async (url) =>
					new Response(String(url).includes("second-model") ? secondBytes : firstBytes),
				resolveDownloadUrl: async (entry) => `https://download.example.test/${entry.modelId}.gguf`,
			},
			[firstArtifact, secondArtifact],
		);

		await Promise.all([
			manager.start({
				modelId: firstArtifact.modelId,
				quantizationId: firstArtifact.quantizationId,
			}),
			manager.start({
				modelId: secondArtifact.modelId,
				quantizationId: secondArtifact.quantizationId,
			}),
		]);
		await vi.waitFor(() =>
			expect(manager.list().filter((entry) => entry.status === "completed")).toHaveLength(2),
		);

		const registered = new Map(
			addModel.mock.calls.map(([input]) => [input.catalog.modelId, input.path] as const),
		);
		const firstPath = registered.get(firstArtifact.modelId);
		const secondPath = registered.get(secondArtifact.modelId);
		expect(firstPath).toBeDefined();
		expect(secondPath).toBeDefined();
		expect(firstPath).not.toBe(secondPath);
		await expect(readFile(firstPath!)).resolves.toEqual(firstBytes);
		await expect(readFile(secondPath!)).resolves.toEqual(secondBytes);
	});

	it("rejects corrupt downloads without promoting or registering them", async () => {
		const { manager, modelsDir, events, addModel } = await setup({
			fetch: async () => new Response(Buffer.from("GGUF-corrupt-data")),
		});

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "failed");

		expect(events.at(-1)).toMatchObject({
			status: "failed",
			error: "The downloaded model failed its integrity check.",
		});
		expect(await readdir(modelsDir)).toEqual([]);
		expect(addModel).not.toHaveBeenCalled();
	});

	it("stops streaming as soon as a response exceeds the declared artifact size", async () => {
		const expectedBytes = Buffer.from("GGUF-model-data");
		const oversizedBytes = Buffer.concat([expectedBytes, Buffer.from("-unexpected")]);
		const { manager, modelsDir, events, addModel } = await setup(
			{ fetch: async () => new Response(oversizedBytes) },
			[artifact({}, expectedBytes)],
		);

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "failed");

		expect(events.at(-1)).toMatchObject({
			status: "failed",
			error: "The downloaded model failed its integrity check.",
		});
		expect(await readdir(modelsDir)).toEqual([]);
		expect(addModel).not.toHaveBeenCalled();
	});

	it("rejects a checksum-valid download without a GGUF header", async () => {
		const bytes = Buffer.from("NOPE-model-data");
		const { manager, modelsDir, events, addModel } = await setup(
			{ fetch: async () => new Response(bytes) },
			[artifact({}, bytes)],
		);

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "failed");

		expect(events.at(-1)).toMatchObject({
			status: "failed",
			error: "The downloaded file is not a valid GGUF model.",
		});
		expect(await readdir(modelsDir)).toEqual([]);
		expect(addModel).not.toHaveBeenCalled();
	});

	it("sanitizes disk-space failures", async () => {
		const diskSpaceError = Object.assign(new Error("write failed"), { code: "ENOSPC" });
		const { manager, modelsDir, events, addModel } = await setup({
			fetch: async () =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.error(diskSpaceError);
						},
					}),
				),
		});

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "failed");

		expect(events.at(-1)).toMatchObject({
			status: "failed",
			error: "There is not enough disk space to download this model.",
		});
		expect(await readdir(modelsDir)).toEqual([]);
		expect(addModel).not.toHaveBeenCalled();
	});

	it("keeps generated filenames inside the models directory", async () => {
		const unsafeArtifact = artifact({
			modelName: "../Odd: Model",
			quantization: "../Q4\\unsafe",
		});
		const { manager, modelsDir, addModel } = await setup({}, [unsafeArtifact]);

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "completed");

		const destination = path.join(
			modelsDir,
			`Odd-Model_Q4-unsafe_${artifactIdentitySuffix(unsafeArtifact)}.gguf`,
		);
		expect(addModel).toHaveBeenCalledWith(expect.objectContaining({ path: destination }));
		expect(await readdir(modelsDir)).toEqual([
			`Odd-Model_Q4-unsafe_${artifactIdentitySuffix(unsafeArtifact)}.gguf`,
		]);
	});

	it("uses safe filename fallbacks when artifact labels contain no usable characters", async () => {
		const unsafeArtifact = artifact({ modelName: "../", quantization: "??" });
		const { manager, modelsDir, addModel } = await setup({}, [unsafeArtifact]);

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "completed");

		const destination = path.join(
			modelsDir,
			`model_quantized_${artifactIdentitySuffix(unsafeArtifact)}.gguf`,
		);
		expect(addModel).toHaveBeenCalledWith(expect.objectContaining({ path: destination }));
		expect(await readdir(modelsDir)).toEqual([
			`model_quantized_${artifactIdentitySuffix(unsafeArtifact)}.gguf`,
		]);
	});

	it("preserves partials across startup and reuses an already verified model", async () => {
		const bytes = Buffer.from("GGUF-model-data");
		const root = await mkdtemp(path.join(tmpdir(), "model-download-manager-stale-"));
		roots.push(root);
		const modelsDir = path.join(root, "models");
		await mkdir(modelsDir, { recursive: true });
		await writeFile(path.join(modelsDir, "resumable.gguf.part"), "partial");
		await writeFile(
			path.join(modelsDir, "resumable.gguf.part.json"),
			JSON.stringify({
				modelId: "other-model",
				quantizationId: "other-model-q4",
				totalBytes: 100,
				sha256: "abc",
				parts: [{ start: 0, end: 100, completed: 7 }],
			}),
		);
		const destinationName = `Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`;
		await writeFile(path.join(modelsDir, destinationName), bytes);
		const fetch = vi.fn();
		const { manager, addModel } = await setup({ modelsDir, fetch });

		expect((await readdir(modelsDir)).toSorted()).toEqual([
			destinationName,
			"resumable.gguf.part",
			"resumable.gguf.part.json",
		]);
		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await waitForStatus(manager, "completed");

		expect(fetch).not.toHaveBeenCalled();
		expect(addModel).toHaveBeenCalledOnce();
	});

	it("aborts during shutdown while preserving partial files for resume after restart", async () => {
		const bytes = Buffer.from("GGUF-model-data");
		const firstFetch = vi.fn(
			async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(bytes.subarray(0, 4));
						},
					}),
					{ status: 200, headers: { "content-length": String(bytes.byteLength) } },
				),
		);
		const { manager, modelsDir, addModel } = await setup({ fetch: firstFetch });

		await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
		await vi.waitFor(() => expect(manager.list()[0]?.transferredBytes).toBe(4));
		await manager.dispose();

		expect(manager.list()[0]?.status).toBe("cancelled");
		expect(addModel).not.toHaveBeenCalled();
		const partName = `Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf.part`;
		expect((await readdir(modelsDir)).toSorted()).toEqual([partName, `${partName}.json`]);

		const secondFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
			expect(new Headers(init?.headers).get("range")).toBe("bytes=4-");
			return new Response(bytes.subarray(4), {
				status: 206,
				headers: { "content-range": `bytes 4-${bytes.byteLength - 1}/${bytes.byteLength}` },
			});
		});
		const restarted = await setup({ modelsDir, fetch: secondFetch });
		await restarted.manager.start({
			modelId: "catalog-model",
			quantizationId: "catalog-model-q4",
		});
		await waitForStatus(restarted.manager, "completed");

		expect(secondFetch).toHaveBeenCalledOnce();
		expect(restarted.addModel).toHaveBeenCalledOnce();
	});

	it("does not start a download when shutdown finishes during artifact resolution", async () => {
		let finishResolution: ((entry: CatalogDownloadArtifact) => void) | undefined;
		const resolveArtifact = vi.fn(
			async () =>
				new Promise<CatalogDownloadArtifact>((resolve) => {
					finishResolution = resolve;
				}),
		);
		const fetch = vi.fn(async () => new Response(Buffer.from("GGUF-model-data")));
		const { manager, addModel } = await setup({ resolveArtifact, fetch });
		const pendingStart = manager.start({
			modelId: "catalog-model",
			quantizationId: "catalog-model-q4",
		});
		await vi.waitFor(() => expect(resolveArtifact).toHaveBeenCalledOnce());

		await manager.dispose();
		finishResolution?.(artifact());

		await expect(pendingStart).rejects.toThrow(
			"Model downloads are unavailable while shutting down.",
		);
		expect(manager.list()).toEqual([]);
		expect(fetch).not.toHaveBeenCalled();
		expect(addModel).not.toHaveBeenCalled();
	});

	it("guards unknown downloads and remains disposed after repeated shutdown", async () => {
		const { manager } = await setup();
		const identity = { modelId: "missing-model", quantizationId: "missing-quantization" };

		expect(() => manager.cancel(identity)).toThrow("No matching model download is active.");
		await manager.dispose();
		await manager.dispose();
		await expect(manager.start(identity)).rejects.toThrow(
			"Model downloads are unavailable while shutting down.",
		);
	});

	describe("an artifact with extra files", () => {
		const files = {
			main: new Uint8Array(Buffer.from("GGUF-main-shard")),
			shard: new Uint8Array(Buffer.from("GGUF-second-shard")),
			draft: new Uint8Array(Buffer.from("GGUF-draft")),
		};
		const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
		const multiFile = artifact(
			{
				source: "test/catalog",
				fileName: "model-00001-of-00002.gguf",
				files: [
					{
						role: "shard",
						name: "model-00002-of-00002.gguf",
						sizeBytes: files.shard.byteLength,
						sha256: sha(files.shard),
					},
					{
						role: "draft",
						name: "draft.gguf",
						sizeBytes: files.draft.byteLength,
						sha256: sha(files.draft),
					},
				],
			},
			files.main,
		);
		const urls = (file?: { name: string }) =>
			`https://download.example.test/${file?.name ?? "main"}`;
		const bodies: Record<string, Uint8Array<ArrayBuffer>> = {
			"https://download.example.test/main": files.main,
			"https://download.example.test/model-00002-of-00002.gguf": files.shard,
			"https://download.example.test/draft.gguf": files.draft,
		};

		it("downloads every file into one folder, keeping their names, and registers them", async () => {
			const { manager, modelsDir, addModel } = await setup(
				{
					resolveDownloadUrl: async (_artifact, _signal, file) => urls(file),
					fetch: async (url) => new Response(bodies[String(url)] ?? null),
				},
				[multiFile],
			);

			const started = await manager.start({
				source: "test/catalog",
				modelId: "catalog-model",
				quantizationId: "catalog-model-q4",
			});
			expect(started.totalBytes).toBe(
				files.main.byteLength + files.shard.byteLength + files.draft.byteLength,
			);
			await waitForStatus(manager, "completed");

			const folder = path.join(
				modelsDir,
				`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(multiFile)}`,
			);
			expect((await readdir(folder)).toSorted()).toEqual([
				"draft.gguf",
				"model-00001-of-00002.gguf",
				"model-00002-of-00002.gguf",
			]);
			expect(addModel).toHaveBeenCalledWith(
				expect.objectContaining({
					path: path.join(folder, "model-00001-of-00002.gguf"),
					catalog: expect.objectContaining({
						source: "test/catalog",
						files: [{ role: "draft", path: path.join(folder, "draft.gguf") }],
					}),
					sizeBytes: started.totalBytes,
				}),
			);
		});

		it("removes the whole folder when one file fails its integrity check", async () => {
			const { manager, modelsDir, addModel } = await setup(
				{
					resolveDownloadUrl: async (_artifact, _signal, file) => urls(file),
					fetch: async (url) =>
						new Response(
							String(url).endsWith("draft.gguf")
								? Buffer.from("GGUF-tampered")
								: (bodies[String(url)] ?? null),
						),
				},
				[multiFile],
			);

			await manager.start({
				source: "test/catalog",
				modelId: "catalog-model",
				quantizationId: "catalog-model-q4",
			});
			await waitForStatus(manager, "failed");

			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});
	});

	describe("resilience, retries, and resume", () => {
		it("retries transient HTTP statuses and network errors with exponential backoff", async () => {
			const delays: number[] = [];
			const retryDelay = vi.fn(async (ms: number) => {
				delays.push(ms);
			});
			const fetch = vi
				.fn()
				.mockResolvedValueOnce(new Response(null, { status: 503 }))
				.mockResolvedValueOnce(new Response(null, { status: 429 }))
				.mockResolvedValueOnce(new Response(null, { status: 408 }))
				.mockRejectedValueOnce(new TypeError("socket hang up"))
				.mockResolvedValueOnce(new Response(Buffer.from("GGUF-model-data")));

			const { manager, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(fetch).toHaveBeenCalledTimes(5);
			expect(delays).toEqual([1000, 2000, 4000, 8000]);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("fails after 8 consecutive zero-progress transient attempts", async () => {
			const delays: number[] = [];
			const retryDelay = vi.fn(async (ms: number) => {
				delays.push(ms);
			});
			const fetch = vi.fn(async () => new Response(null, { status: 503 }));

			const { manager, events, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(fetch).toHaveBeenCalledTimes(8);
			expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "The model download was interrupted. Try again to resume.",
			});
			expect(addModel).not.toHaveBeenCalled();
		});

		it("retries when connecting exceeds connectTimeoutMs", async () => {
			const delays: number[] = [];
			const retryDelay = vi.fn(async (ms: number) => {
				delays.push(ms);
			});
			const fetch = vi
				.fn()
				.mockImplementationOnce(
					(_url: string | URL | Request, init?: RequestInit) =>
						new Promise<Response>((_resolve, reject) => {
							init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
								once: true,
							});
						}),
				)
				.mockResolvedValueOnce(new Response(Buffer.from("GGUF-model-data")));

			const { manager, addModel } = await setup({ fetch, retryDelay, connectTimeoutMs: 25 });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(fetch).toHaveBeenCalledTimes(2);
			expect(delays).toEqual([1000]);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("retries when an active stream stalls past idleTimeoutMs", async () => {
			const delays: number[] = [];
			const retryDelay = vi.fn(async (ms: number) => {
				delays.push(ms);
			});
			let firstCancelled = false;
			const fetch = vi
				.fn()
				.mockResolvedValueOnce(
					new Response(
						new ReadableStream<Uint8Array>({
							start(controller) {
								controller.enqueue(Buffer.from("GGUF"));
							},
							cancel() {
								firstCancelled = true;
							},
						}),
					),
				)
				.mockResolvedValueOnce(new Response(Buffer.from("GGUF-model-data")));

			const { manager, addModel } = await setup({ fetch, retryDelay, idleTimeoutMs: 25 });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(firstCancelled).toBe(true);
			expect(fetch).toHaveBeenCalledTimes(2);
			expect(delays).toEqual([1000]);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("resumes mid-file via Range without sending If-Match and ignores ETag changes across CDN edges", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const seenHeaders: Record<string, string>[] = [];
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
				const headers = Object.fromEntries(new Headers(init?.headers).entries());
				seenHeaders.push(headers);
				if (seenHeaders.length === 1) {
					return new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { etag: '"edge-1"', "content-length": String(bytes.byteLength) },
					});
				}
				return new Response(bytes.subarray(5), {
					status: 206,
					headers: {
						etag: '"edge-2"',
						"content-range": `bytes 5-${bytes.byteLength - 1}/${bytes.byteLength}`,
					},
				});
			});

			const { manager, modelsDir, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(seenHeaders).toEqual([
				{ "accept-encoding": "identity" },
				{ "accept-encoding": "identity", range: "bytes=5-" },
			]);
			const destination = path.join(
				modelsDir,
				`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`,
			);
			expect(await readFile(destination)).toEqual(bytes);
			expect(await readdir(modelsDir)).toEqual([path.basename(destination)]);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("accepts 206 sub-range windows and continues immediately without backoff", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const seenRanges: Array<string | null> = [];
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi
				.fn()
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					seenRanges.push(new Headers(init?.headers).get("range"));
					return new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					});
				})
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					seenRanges.push(new Headers(init?.headers).get("range"));
					return new Response(bytes.subarray(5, 10), {
						status: 206,
						headers: { "content-range": `bytes 5-9/${bytes.byteLength}` },
					});
				})
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					seenRanges.push(new Headers(init?.headers).get("range"));
					return new Response(bytes.subarray(10), {
						status: 206,
						headers: { "content-range": `bytes 10-${bytes.byteLength - 1}/*` },
					});
				});

			const { manager, modelsDir, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(seenRanges).toEqual([null, "bytes=5-", "bytes=10-"]);
			// Only the initial premature EOF triggered backoff; the valid 206 sub-range continued immediately
			expect(retryDelay).toHaveBeenCalledTimes(1);
			const destination = path.join(
				modelsDir,
				`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`,
			);
			expect(await readFile(destination)).toEqual(bytes);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("appends and verifies when a server honors Range with HTTP 200 and remaining Content-Length", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi
				.fn()
				.mockResolvedValueOnce(
					new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					}),
				)
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					expect(new Headers(init?.headers).get("range")).toBe("bytes=5-");
					return new Response(bytes.subarray(5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength - 5) },
					});
				});

			const { manager, modelsDir, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			const destination = path.join(
				modelsDir,
				`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`,
			);
			expect(await readFile(destination)).toEqual(bytes);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("resets the transient failure budget whenever an attempt writes new bytes", async () => {
			const bytes = Buffer.from("GGUF-model-data"); // 15 bytes -> 15 one-byte drops (> 8 attempts)
			const delays: number[] = [];
			const retryDelay = vi.fn(async (ms: number) => {
				delays.push(ms);
			});
			let cursor = 0;
			const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
				const rangeHeader = new Headers(init?.headers).get("range");
				const start = rangeHeader ? Number(/^bytes=(\d+)-$/.exec(rangeHeader)?.[1] ?? 0) : 0;
				const nextEnd = Math.min(start + 1, bytes.byteLength);
				cursor = nextEnd;
				const chunk = bytes.subarray(start, nextEnd);
				return start === 0
					? new Response(chunk, {
							status: 200,
							headers: { "content-length": String(bytes.byteLength) },
						})
					: new Response(chunk, {
							status: 206,
							headers: {
								"content-range": `bytes ${start}-${bytes.byteLength - 1}/${bytes.byteLength}`,
							},
						});
			});

			const { manager, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(cursor).toBe(bytes.byteLength);
			expect(fetch).toHaveBeenCalledTimes(bytes.byteLength);
			expect(delays).toEqual(Array(bytes.byteLength - 1).fill(1000));
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("restarts from zero on 416 or when the server ignores Range with 200", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const seenRanges: Array<string | null> = [];
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi
				.fn()
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					seenRanges.push(new Headers(init?.headers).get("range"));
					return new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					});
				})
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					seenRanges.push(new Headers(init?.headers).get("range"));
					return new Response(null, { status: 416 });
				})
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					seenRanges.push(new Headers(init?.headers).get("range"));
					return new Response(bytes.subarray(0, 4), { status: 200 });
				})
				.mockImplementationOnce(async (_url: string | URL | Request, init?: RequestInit) => {
					seenRanges.push(new Headers(init?.headers).get("range"));
					// Server ignores Range and responds 200 with full body
					return new Response(bytes, {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					});
				});

			const { manager, modelsDir, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(seenRanges).toEqual([null, "bytes=5-", null, "bytes=4-"]);
			const destination = path.join(
				modelsDir,
				`Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf`,
			);
			expect(await readFile(destination)).toEqual(bytes);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("fails immediately without retrying on 416 when offset is zero", async () => {
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi.fn(async () => new Response(null, { status: 416 }));

			const { manager, modelsDir, events, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(fetch).toHaveBeenCalledTimes(1);
			expect(retryDelay).not.toHaveBeenCalled();
			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "The model file could not be downloaded.",
			});
			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("caps 416 restarts to one reset per file", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi
				.fn()
				.mockResolvedValueOnce(
					new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					}),
				)
				.mockResolvedValueOnce(new Response(null, { status: 416 }))
				.mockResolvedValueOnce(
					new Response(bytes.subarray(0, 4), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					}),
				)
				.mockResolvedValueOnce(new Response(null, { status: 416 }));

			const { manager, modelsDir, events, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(fetch).toHaveBeenCalledTimes(4);
			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "The model file could not be downloaded.",
			});
			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("does not reset transient retries when a non-Range server drops at oscillating sizes below the prior peak", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const retryDelay = vi.fn(async () => undefined);
			const dropSizes = [5, 3, 4, 3, 4, 3, 4, 3, 4];
			let attempt = 0;
			const fetch = vi.fn(async () => {
				const size = dropSizes[attempt] ?? 4;
				attempt += 1;
				return new Response(bytes.subarray(0, size), {
					status: 200,
					headers: { "content-length": String(bytes.byteLength) },
				});
			});

			const { manager, events, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(fetch).toHaveBeenCalledTimes(8);
			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "The model download was interrupted. Try again to resume.",
			});
			expect(addModel).not.toHaveBeenCalled();
		});

		it("fails with identityChanged and removes partial on mismatched Content-Range total", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi
				.fn()
				.mockResolvedValueOnce(
					new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					}),
				)
				.mockResolvedValueOnce(
					new Response(bytes.subarray(5), {
						status: 206,
						headers: { "content-range": `bytes 5-19/20` },
					}),
				);

			const { manager, modelsDir, events, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "The model was updated on the server. Try again to download the latest files.",
			});
			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("preserves partial files after transient failure so a manual retry resumes via Range", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const retryDelay = vi.fn(async () => undefined);
			let attempt = 0;
			const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
				attempt += 1;
				if (attempt === 1) {
					return new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					});
				}
				if (attempt <= 8) {
					return new Response(null, { status: 503 });
				}
				expect(new Headers(init?.headers).get("range")).toBe("bytes=5-");
				return new Response(bytes.subarray(5), {
					status: 206,
					headers: { "content-range": `bytes 5-${bytes.byteLength - 1}/${bytes.byteLength}` },
				});
			});

			const { manager, modelsDir, addModel } = await setup({ fetch, retryDelay });
			const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };
			await manager.start(identity);
			await waitForStatus(manager, "failed");

			const partName = `Catalog-Model_Q4_K_M_${artifactIdentitySuffix(artifact())}.gguf.part`;
			expect((await readdir(modelsDir)).toSorted()).toEqual([partName, `${partName}.json`]);

			await manager.start(identity);
			await waitForStatus(manager, "completed");

			expect(addModel).toHaveBeenCalledOnce();
		});

		it("renews expired download URLs on 401/403 up to two times without consuming transient retries", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			let urlVersion = 0;
			const resolveDownloadUrl = vi.fn(
				async () => `https://download.example.test/v${++urlVersion}`,
			);
			const retryDelay = vi.fn(async () => undefined);
			let call = 0;
			const fetch = vi.fn(async (url: string | URL | Request) => {
				call += 1;
				if (call === 1) {
					expect(String(url)).toBe("https://download.example.test/v1");
					return new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					});
				}
				if (call === 2) {
					expect(String(url)).toBe("https://download.example.test/v1");
					return new Response(null, { status: 401 });
				}
				if (call === 3) {
					expect(String(url)).toBe("https://download.example.test/v2");
					return new Response(null, { status: 403 });
				}
				expect(String(url)).toBe("https://download.example.test/v3");
				return new Response(bytes.subarray(5), {
					status: 206,
					headers: { "content-range": `bytes 5-${bytes.byteLength - 1}/${bytes.byteLength}` },
				});
			});

			const { manager, addModel } = await setup({ fetch, resolveDownloadUrl, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(resolveDownloadUrl).toHaveBeenCalledTimes(3);
			expect(retryDelay).toHaveBeenCalledTimes(1);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("fails with accessExpired after exhausting URL renewals on 401/403", async () => {
			let urlVersion = 0;
			const resolveDownloadUrl = vi.fn(
				async () => `https://download.example.test/v${++urlVersion}`,
			);
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi.fn(async () => new Response(null, { status: 403 }));

			const { manager, events, addModel } = await setup({ fetch, resolveDownloadUrl, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(resolveDownloadUrl).toHaveBeenCalledTimes(3);
			expect(retryDelay).not.toHaveBeenCalled();
			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "The download link expired before the download finished. Try again to continue.",
			});
			expect(addModel).not.toHaveBeenCalled();
		});

		it("fails immediately without retrying on 404", async () => {
			const retryDelay = vi.fn(async () => undefined);
			const fetch = vi.fn(async () => new Response(null, { status: 404 }));

			const { manager, events, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(fetch).toHaveBeenCalledTimes(1);
			expect(retryDelay).not.toHaveBeenCalled();
			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "This model file is not available right now.",
			});
			expect(addModel).not.toHaveBeenCalled();
		});

		it("retries file placement on transient EBUSY and EPERM rename errors", async () => {
			let attempts = 0;
			const renameMock = vi.fn(async (from: string, to: string) => {
				attempts += 1;
				if (attempts === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" });
				if (attempts === 2) throw Object.assign(new Error("perm"), { code: "EPERM" });
				await rename(from, to);
			});

			const { manager, addModel } = await setup({ rename: renameMock, renameRetryDelayMs: 0 });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(renameMock).toHaveBeenCalledTimes(3);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("classifies persistent EBUSY rename failures as filesInUse after exhausting retries", async () => {
			const renameMock = vi.fn(async () => {
				throw Object.assign(new Error("locked"), { code: "EBUSY" });
			});

			const { manager, events, addModel } = await setup({
				rename: renameMock,
				renameRetryDelayMs: 0,
			});
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(renameMock).toHaveBeenCalledTimes(5);
			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "Some model files are in use. Close other apps using this model and try again.",
			});
			expect(addModel).not.toHaveBeenCalled();
		});

		it("classifies EDQUOT errors as disk full", async () => {
			const quotaError = Object.assign(new Error("quota exceeded"), { code: "EDQUOT" });
			const { manager, events, addModel } = await setup({
				fetch: async () =>
					new Response(
						new ReadableStream({
							start(controller) {
								controller.error(quotaError);
							},
						}),
					),
			});

			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "There is not enough disk space to download this model.",
			});
			expect(addModel).not.toHaveBeenCalled();
		});

		it("cancels immediately during retry backoff sleep and removes partial files", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			let enteredBackoff: (() => void) | undefined;
			const backoffStarted = new Promise<void>((resolve) => {
				enteredBackoff = resolve;
			});
			const retryDelay = vi.fn(
				(_ms: number, signal: AbortSignal) =>
					new Promise<void>((resolve) => {
						enteredBackoff?.();
						if (signal.aborted) {
							resolve();
							return;
						}
						signal.addEventListener("abort", () => resolve(), { once: true });
					}),
			);
			const fetch = vi.fn(
				async () =>
					new Response(bytes.subarray(0, 5), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					}),
			);

			const { manager, modelsDir, addModel } = await setup({ fetch, retryDelay });
			const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };
			await manager.start(identity);
			await backoffStarted;

			manager.cancel(identity);
			await waitForStatus(manager, "cancelled");

			expect(fetch).toHaveBeenCalledTimes(1);
			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("cancels immediately during connect wait and leaves no partial files", async () => {
			let connectStarted: (() => void) | undefined;
			const waitingForConnect = new Promise<void>((resolve) => {
				connectStarted = resolve;
			});
			const fetch = vi.fn(
				(_url: string | URL | Request, init?: RequestInit) =>
					new Promise<Response>((_resolve, reject) => {
						connectStarted?.();
						init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
							once: true,
						});
					}),
			);

			const { manager, modelsDir, addModel } = await setup({ fetch });
			const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };
			await manager.start(identity);
			await waitingForConnect;

			manager.cancel(identity);
			await waitForStatus(manager, "cancelled");

			expect(fetch).toHaveBeenCalledTimes(1);
			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("emits incremental verifying progress and supports cancellation during verification", async () => {
			const bytes = Buffer.alloc(3 * 1024 * 1024, 0x61);
			bytes.write("GGUF", 0, "ascii");
			const largeArtifact = artifact({}, bytes);
			const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };

			const { manager, events } = await setup({ fetch: async () => new Response(bytes) }, [
				largeArtifact,
			]);
			await manager.start(identity);
			await waitForStatus(manager, "completed");

			const verifyingPercentages = events
				.filter((event) => event.status === "verifying")
				.map((event) => event.percentage);
			expect(verifyingPercentages).toEqual([0, 33, 66, 99]);

			let cancelledDuringVerify = false;
			const {
				manager: cancellingManager,
				modelsDir,
				addModel,
			} = await setup(
				{
					fetch: async () => new Response(bytes),
					emit: (event) => {
						if (!cancelledDuringVerify && event.status === "verifying") {
							cancelledDuringVerify = true;
							cancellingManager.cancel(identity);
						}
					},
				},
				[largeArtifact],
			);
			await cancellingManager.start(identity);
			await waitForStatus(cancellingManager, "cancelled");

			expect(cancelledDuringVerify).toBe(true);
			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("resets retry progress tracking after a 416 restart from zero", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const delays: number[] = [];
			const retryDelay = vi.fn(async (ms: number) => {
				delays.push(ms);
			});
			let call = 0;
			let cursor = 0;
			const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
				call += 1;
				if (call === 1) {
					return new Response(bytes.subarray(0, 10), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					});
				}
				if (call === 2) {
					return new Response(null, { status: 416 });
				}
				const range = new Headers(init?.headers).get("range");
				if (!range) {
					cursor = 1;
					return new Response(bytes.subarray(0, 1), {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					});
				}
				const start = Number(range.slice("bytes=".length, -1));
				const next = Math.min(bytes.byteLength, start + 1);
				cursor = next;
				return new Response(bytes.subarray(start, next), {
					status: 206,
					headers: {
						"content-range": `bytes ${start}-${bytes.byteLength - 1}/${bytes.byteLength}`,
					},
				});
			});

			const { manager, addModel } = await setup({ fetch, retryDelay });
			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "completed");

			expect(cursor).toBe(bytes.byteLength);
			expect(delays.every((ms) => ms === 1000)).toBe(true);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("removes the promoted model file when cancelled during file placement", async () => {
			const identity = { modelId: "catalog-model", quantizationId: "catalog-model-q4" };
			const { manager, modelsDir, addModel } = await setup({
				rename: async (from: string, to: string) => {
					await rename(from, to);
					manager.cancel(identity);
				},
			});

			await manager.start(identity);
			await waitForStatus(manager, "cancelled");

			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("removes non-empty partial files on mid-transfer ENOSPC failures", async () => {
			const bytes = Buffer.from("GGUF-model-data");
			const diskSpaceError = Object.assign(new Error("no space left"), { code: "ENOSPC" });
			const { manager, modelsDir, events, addModel } = await setup({
				fetch: async () =>
					new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(bytes.subarray(0, 6));
								controller.error(diskSpaceError);
							},
						}),
						{
							status: 200,
							headers: { "content-length": String(bytes.byteLength) },
						},
					),
			});

			await manager.start({ modelId: "catalog-model", quantizationId: "catalog-model-q4" });
			await waitForStatus(manager, "failed");

			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "There is not enough disk space to download this model.",
			});
			expect(await readdir(modelsDir)).toEqual([]);
			expect(addModel).not.toHaveBeenCalled();
		});

		it("evicts orphaned and expired partial files on initialize while keeping fresh resumable partials", async () => {
			const { manager, modelsDir } = await setup();
			const validSidecar = JSON.stringify({
				modelId: "catalog-model",
				quantizationId: "catalog-model-q4",
				totalBytes: 100,
				sha256: "abc",
				parts: [{ start: 0, end: 100, completed: 5 }],
			});

			const orphanPart = path.join(modelsDir, "orphan.gguf.part");
			const orphanSidecar = path.join(modelsDir, "orphan-sidecar.gguf.part.json");
			const expiredPart = path.join(modelsDir, "expired.gguf.part");
			const expiredSidecar = `${expiredPart}.json`;
			const freshPart = path.join(modelsDir, "fresh.gguf.part");
			const freshSidecar = `${freshPart}.json`;

			await Promise.all([
				writeFile(orphanPart, "stale"),
				writeFile(orphanSidecar, validSidecar),
				writeFile(expiredPart, "old"),
				writeFile(expiredSidecar, validSidecar),
				writeFile(freshPart, "recent"),
				writeFile(freshSidecar, validSidecar),
			]);
			const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
			await utimes(expiredPart, eightDaysAgo, eightDaysAgo);

			await manager.initialize();

			expect((await readdir(modelsDir)).sort()).toEqual([
				"fresh.gguf.part",
				"fresh.gguf.part.json",
			]);
		});
	});
	describe("parallel ranged parts", () => {
		it("downloads a file larger than one part as byte ranges and assembles it", async () => {
			const bytes = partedBytes();
			const server = rangeServer(bytes);
			const { manager, modelsDir, addModel } = await setup(
				{ fetch: server.fetch, ...tenByteParts },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(server.requests.map((request) => request.range).toSorted()).toEqual([
				"bytes=0-9",
				"bytes=10-19",
				"bytes=20-29",
				"bytes=30-",
			]);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
			expect(await readdir(modelsDir)).toHaveLength(1);
			expect(addModel).toHaveBeenCalledOnce();
		});

		it("fetches parts concurrently without exceeding the per-host connection cap", async () => {
			const bytes = partedBytes();
			const gate = deferred();
			const server = rangeServer(bytes, { gate: gate.promise });
			const { manager, modelsDir } = await setup(
				{ fetch: server.fetch, ...tenByteParts, maxConnectionsPerHost: 3 },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await vi.waitFor(() => expect(server.state.inFlight).toBe(3));
			expect(server.requests).toHaveLength(3);
			gate.resolve();
			await waitForStatus(manager, "completed");

			expect(server.state.maxInFlight).toBe(3);
			expect(server.requests).toHaveLength(4);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});
		it("shares the connection cap between downloads from the same host", async () => {
			const bytes = partedBytes();
			const gate = deferred();
			const server = rangeServer(bytes, { gate: gate.promise });
			const { manager } = await setup(
				{ fetch: server.fetch, ...tenByteParts, maxConnectionsPerHost: 2 },
				[artifact({}, bytes), otherArtifact(bytes)],
			);

			await manager.start(partIdentity);
			await manager.start(otherIdentity);
			await vi.waitFor(() => expect(server.state.inFlight).toBe(2));
			expect(server.requests).toHaveLength(2);
			gate.resolve();
			await vi.waitFor(() =>
				expect(manager.list().map((download) => download.status)).toEqual([
					"completed",
					"completed",
				]),
			);

			expect(server.state.maxInFlight).toBe(2);
		});

		it("gives each download host its own connection cap", async () => {
			const bytes = partedBytes();
			const gate = deferred();
			const server = rangeServer(bytes, { gate: gate.promise });
			const { manager } = await setup(
				{
					fetch: server.fetch,
					...tenByteParts,
					maxConnectionsPerHost: 2,
					resolveDownloadUrl: async (entry) => `https://${entry.modelId}.example.test/model.gguf`,
				},
				[artifact({}, bytes), otherArtifact(bytes)],
			);

			await manager.start(partIdentity);
			await manager.start(otherIdentity);
			await vi.waitFor(() => expect(server.state.inFlight).toBe(4));
			gate.resolve();
			await vi.waitFor(() =>
				expect(manager.list().map((download) => download.status)).toEqual([
					"completed",
					"completed",
				]),
			);

			expect(server.state.maxInFlight).toBe(4);
		});

		it("does not time out parts that are waiting for a connection", async () => {
			const bytes = partedBytes();
			const retryDelay = vi.fn(async () => undefined);
			const server = rangeServer(bytes, {
				respond: (request) =>
					new Response(
						new ReadableStream<Uint8Array>({
							start(controller) {
								// A slow body: longer than the connect timeout the queued parts would hit.
								setTimeout(() => {
									controller.enqueue(bytes.subarray(request.start, request.end));
									controller.close();
								}, 60);
							},
						}),
						{
							status: 206,
							headers: {
								"content-range": `bytes ${request.start}-${request.end - 1}/${bytes.byteLength}`,
							},
						},
					),
			});
			const { manager, modelsDir } = await setup(
				{
					fetch: server.fetch,
					retryDelay,
					...tenByteParts,
					maxConnectionsPerHost: 1,
					connectTimeoutMs: 20,
				},
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(retryDelay).not.toHaveBeenCalled();
			expect(server.requests).toHaveLength(4);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("retries only the part that failed, from where that part stopped", async () => {
			const bytes = partedBytes();
			const retryDelay = vi.fn(async () => undefined);
			const seen = new Set<number>();
			const server = rangeServer(bytes, {
				respond: (request) => {
					if (seen.has(request.start)) return undefined;
					seen.add(request.start);
					if (request.start === 10) return new Response(null, { status: 503 });
					if (request.start === 20) return shortRange(bytes, request, 4, "end");
					return undefined;
				},
			});
			const { manager, modelsDir } = await setup(
				{ fetch: server.fetch, retryDelay, ...tenByteParts },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(sortedRanges(server.requests)).toEqual([
				"bytes=0-9",
				"bytes=10-19",
				"bytes=10-19",
				"bytes=20-29",
				"bytes=24-29",
				"bytes=30-",
			]);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("stops the other parts when one fails for good, and a retry fetches only what is missing", async () => {
			const bytes = partedBytes();
			let failing = true;
			const server = rangeServer(bytes, {
				respond: async (request) => {
					if (!failing || request.start === 0) return undefined;
					if (request.start === 10) return shortRange(bytes, request, 5, "hang");
					if (request.start === 30) return shortRange(bytes, request, 0, "hang");
					await vi.waitFor(() => expect(manager.list()[0]?.transferredBytes).toBe(15));
					return new Response(null, { status: 404 });
				},
			});
			const { manager, modelsDir, events } = await setup({ fetch: server.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);

			await manager.start(partIdentity);
			await waitForStatus(manager, "failed");

			expect(events.at(-1)).toMatchObject({
				status: "failed",
				error: "This model file is not available right now.",
			});
			const firstRun = server.requests.length;

			failing = false;
			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(sortedRanges(server.requests.slice(firstRun))).toEqual([
				"bytes=15-19",
				"bytes=20-29",
				"bytes=30-",
			]);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("resumes after shutdown with the part boundaries it started with", async () => {
			const bytes = partedBytes();
			const interrupted = rangeServer(bytes, {
				respond: (request) => {
					if (request.start === 0) return undefined;
					return shortRange(bytes, request, request.start === 10 ? 5 : 0, "hang");
				},
			});
			const first = await setup({ fetch: interrupted.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);
			await first.manager.start(partIdentity);
			await vi.waitFor(() => expect(first.manager.list()[0]?.transferredBytes).toBe(15));
			await first.manager.dispose();

			const server = rangeServer(bytes);
			const restarted = await setup(
				{
					modelsDir: first.modelsDir,
					fetch: server.fetch,
					minPartBytes: 20,
					maxPartBytes: 20,
				},
				[artifact({}, bytes)],
			);
			await restarted.manager.start(partIdentity);
			await waitForStatus(restarted.manager, "completed");

			expect(sortedRanges(server.requests)).toEqual(["bytes=15-19", "bytes=20-29", "bytes=30-"]);
			expect(await readFile(placedPath(first.modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("keeps progress made before the app stopped without shutting down", async () => {
			const bytes = partedBytes();
			const interrupted = rangeServer(bytes, {
				respond: (request) => {
					if (request.start === 0) return undefined;
					return shortRange(bytes, request, request.start === 10 ? 5 : 0, "hang");
				},
			});
			const first = await setup(
				{ fetch: interrupted.fetch, ...tenByteParts, sidecarSaveIntervalMs: 0 },
				[artifact({}, bytes)],
			);
			await first.manager.start(partIdentity);
			// What a crash leaves behind is the models folder as it is on disk right
			// now, so the saved progress has to be read there rather than from the manager.
			const sidecarPath = `${placedPath(first.modelsDir, artifact({}, bytes))}.part.json`;
			await vi.waitFor(async () => {
				const saved = JSON.parse(await readFile(sidecarPath, "utf8")) as {
					parts: Array<{ completed: number }>;
				};
				expect(saved.parts.map((part) => part.completed)).toEqual([10, 5, 0, 0]);
			});
			const crashedModelsDir = path.join(first.root, "after-crash");
			await cp(first.modelsDir, crashedModelsDir, { recursive: true });

			const server = rangeServer(bytes);
			const restarted = await setup(
				{ modelsDir: crashedModelsDir, fetch: server.fetch, ...tenByteParts },
				[artifact({}, bytes)],
			);
			await restarted.manager.start(partIdentity);
			await waitForStatus(restarted.manager, "completed");
			await first.manager.dispose();

			expect(sortedRanges(server.requests)).toEqual(["bytes=15-19", "bytes=20-29", "bytes=30-"]);
			expect(await readFile(placedPath(crashedModelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it.each([
			{
				name: "a sidecar written before downloads had parts",
				partial: Buffer.from("GGUF-"),
				parts: undefined,
			},
			{
				name: "a sidecar whose parts leave a gap",
				partial: Buffer.alloc(40),
				parts: [
					{ start: 0, end: 10, completed: 10 },
					{ start: 20, end: 40, completed: 0 },
				],
			},
			{
				name: "a partial file of the wrong size",
				partial: Buffer.from("GGUF-01"),
				parts: [{ start: 0, end: 40, completed: 40 }],
			},
		])("starts over when it finds $name", async ({ partial, parts }) => {
			const bytes = partedBytes();
			const entry = artifact({}, bytes);
			const root = await mkdtemp(path.join(tmpdir(), "model-download-manager-stale-"));
			roots.push(root);
			const modelsDir = path.join(root, "models");
			await mkdir(modelsDir, { recursive: true });
			const partialPath = `${placedPath(modelsDir, entry)}.part`;
			await writeFile(partialPath, partial);
			await writeFile(
				`${partialPath}.json`,
				JSON.stringify({
					modelId: entry.modelId,
					quantizationId: entry.quantizationId,
					totalBytes: entry.sizeBytes,
					sha256: entry.sha256,
					...(parts ? { parts } : {}),
				}),
			);
			const server = rangeServer(bytes);
			const { manager } = await setup({ modelsDir, fetch: server.fetch, ...tenByteParts }, [entry]);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(sortedRanges(server.requests)).toEqual([
				"bytes=0-9",
				"bytes=10-19",
				"bytes=20-29",
				"bytes=30-",
			]);
			expect(await readFile(placedPath(modelsDir, entry))).toEqual(bytes);
		});

		it("downloads in one request when the server ignores Range", async () => {
			const bytes = partedBytes();
			const server = rangeServer(bytes, {
				respond: () =>
					new Response(bytes, {
						status: 200,
						headers: { "content-length": String(bytes.byteLength) },
					}),
			});
			const { manager, modelsDir } = await setup({ fetch: server.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(server.requests.map((request) => request.range)).toEqual(["bytes=0-9"]);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("hands the whole file to one part when the server stops honoring Range midway", async () => {
			const bytes = partedBytes();
			const server = rangeServer(bytes, {
				respond: (request) => {
					if (request.start === 0) return undefined;
					if (request.start === 10) {
						return new Response(bytes, {
							status: 200,
							headers: { "content-length": String(bytes.byteLength) },
						});
					}
					return shortRange(bytes, request, 3, "hang");
				},
			});
			const { manager, modelsDir } = await setup({ fetch: server.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(server.requests).toHaveLength(4);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("accepts a part answered with HTTP 200 carrying just the requested bytes", async () => {
			const bytes = partedBytes();
			const server = rangeServer(bytes, {
				respond: (request) =>
					request.start === 10
						? new Response(bytes.subarray(10, 20), {
								status: 200,
								headers: { "content-length": "10" },
							})
						: undefined,
			});
			const { manager, modelsDir } = await setup({ fetch: server.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(server.requests).toHaveLength(4);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("renews an expired download URL once for all the parts it was refused on", async () => {
			const bytes = partedBytes();
			let urlVersion = 0;
			const resolveDownloadUrl = vi.fn(
				async () => `https://download.example.test/v${++urlVersion}`,
			);
			const server = rangeServer(bytes, {
				respond: async (request) => {
					if (request.start === 0 || !request.url.endsWith("/v1")) return undefined;
					if (request.start === 30) {
						// This refusal arrives after the others already had the URL renewed.
						await vi.waitFor(() => expect(resolveDownloadUrl).toHaveBeenCalledTimes(2));
					}
					return new Response(null, { status: 403 });
				},
			});
			const { manager, modelsDir } = await setup(
				{ fetch: server.fetch, resolveDownloadUrl, ...tenByteParts },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(resolveDownloadUrl).toHaveBeenCalledTimes(2);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("keeps renewing the download URL as long as the download progresses in between", async () => {
			const bytes = partedBytes();
			let urlVersion = 0;
			const resolveDownloadUrl = vi.fn(
				async () => `https://download.example.test/v${++urlVersion}`,
			);
			const refused = new Set<number>();
			const server = rangeServer(bytes, {
				respond: (request) => {
					if (refused.has(request.start)) return undefined;
					refused.add(request.start);
					return new Response(null, { status: 401 });
				},
			});
			const { manager, modelsDir } = await setup(
				{ fetch: server.fetch, resolveDownloadUrl, ...tenByteParts, maxConnectionsPerHost: 1 },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(resolveDownloadUrl).toHaveBeenCalledTimes(5);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("re-downloads only the part the server refused with 416", async () => {
			const bytes = partedBytes();
			const retryDelay = vi.fn(async () => undefined);
			const server = rangeServer(bytes, {
				respond: (request) => {
					if (request.range === "bytes=15-19") return new Response(null, { status: 416 });
					const firstTry = !server.requests.some(
						(earlier) => earlier.index < request.index && earlier.start === 10,
					);
					if (request.start === 10 && firstTry) return shortRange(bytes, request, 5, "end");
					return undefined;
				},
			});
			const { manager, modelsDir } = await setup(
				{ fetch: server.fetch, retryDelay, ...tenByteParts },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(sortedRanges(server.requests)).toEqual([
				"bytes=0-9",
				"bytes=10-19",
				"bytes=10-19",
				"bytes=15-19",
				"bytes=20-29",
				"bytes=30-",
			]);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("removes the partial download when cancelled mid-transfer", async () => {
			const bytes = partedBytes();
			const server = rangeServer(bytes, {
				respond: (request) =>
					request.start === 0 ? undefined : shortRange(bytes, request, 0, "hang"),
			});
			const { manager, modelsDir } = await setup({ fetch: server.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);

			await manager.start(partIdentity);
			await vi.waitFor(() => expect(manager.list()[0]?.transferredBytes).toBe(10));
			manager.cancel(partIdentity);
			await waitForStatus(manager, "cancelled");

			expect(await readdir(modelsDir)).toEqual([]);
		});

		it("leaves nothing behind when a download fails before receiving any bytes", async () => {
			const bytes = partedBytes();
			const server = rangeServer(bytes, {
				respond: () => new Response(null, { status: 404 }),
			});
			const { manager, modelsDir } = await setup({ fetch: server.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);

			await manager.start(partIdentity);
			await waitForStatus(manager, "failed");

			expect(await readdir(modelsDir)).toEqual([]);
		});

		it("marks a new partial sparse before sizing it, and carries on when that fails", async () => {
			const bytes = partedBytes();
			const sizesWhenMarked: number[] = [];
			const markSparse = vi.fn(async (filePath: string) => {
				sizesWhenMarked.push((await stat(filePath)).size);
				throw new Error("fsutil is unavailable");
			});
			const server = rangeServer(bytes);
			const { manager, modelsDir } = await setup(
				{ fetch: server.fetch, markSparse, ...tenByteParts },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(sizesWhenMarked).toEqual([0]);
			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("never reports progress going backwards while parts arrive out of order", async () => {
			const bytes = partedBytes();
			const server = rangeServer(bytes);
			const { manager, events } = await setup({ fetch: server.fetch, ...tenByteParts }, [
				artifact({}, bytes),
			]);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			const percentages = events
				.filter((event) => event.status === "downloading")
				.map((event) => event.percentage);
			expect(percentages).toEqual(percentages.toSorted((a, b) => a - b));
			expect(percentages.at(-1)).toBe(99);
		});

		it("removes a sidecar left half-written by a crash", async () => {
			const { manager, modelsDir } = await setup();
			await writeFile(path.join(modelsDir, "crashed.gguf.part.json.tmp"), "{");

			await manager.initialize();

			expect(await readdir(modelsDir)).toEqual([]);
		});

		it("does not deadlock when multiple workers fall back to a single stream concurrently", async () => {
			const bytes = partedBytes();
			let releaseWhole: (() => void) | undefined;
			const wholeReady = new Promise<void>((resolve) => {
				releaseWhole = resolve;
			});
			let waitingForWhole = 0;
			const server = rangeServer(bytes, {
				respond: async (request) => {
					if (request.start === 0) return undefined;
					if (request.start === 10 || request.start === 20) {
						waitingForWhole += 1;
						if (waitingForWhole === 2) releaseWhole?.();
						await wholeReady;
						return new Response(bytes, {
							status: 200,
							headers: { "content-length": String(bytes.byteLength) },
						});
					}
					return shortRange(bytes, request, 0, "hang");
				},
			});
			const { manager, modelsDir } = await setup(
				{ fetch: server.fetch, ...tenByteParts, maxConnectionsPerHost: 4 },
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "completed");

			expect(await readFile(placedPath(modelsDir, artifact({}, bytes)))).toEqual(bytes);
		});

		it("cancels a download promptly while its workers are queued behind another download on the same host", async () => {
			const bytes = partedBytes();
			const first = artifact({ modelId: "model-1", quantizationId: "q4" }, bytes);
			const second = artifact({ modelId: "model-2", quantizationId: "q4" }, bytes);
			let firstStarted: (() => void) | undefined;
			const firstActive = new Promise<void>((resolve) => {
				firstStarted = resolve;
			});
			let releaseFirst: (() => void) | undefined;
			const firstCanFinish = new Promise<void>((resolve) => {
				releaseFirst = resolve;
			});
			const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("model-1")) {
					firstStarted?.();
					await firstCanFinish;
					if (init?.signal?.aborted) throw init.signal.reason;
				}
				return new Response(bytes, {
					status: 200,
					headers: { "content-length": String(bytes.byteLength) },
				});
			});
			const { manager } = await setup(
				{
					fetch,
					maxConnectionsPerHost: 1,
					...tenByteParts,
					resolveDownloadUrl: async (a) => `https://shared.example.test/${a.modelId}`,
				},
				[first, second],
			);

			await manager.start({ modelId: "model-1", quantizationId: "q4" });
			await firstActive;
			await manager.start({ modelId: "model-2", quantizationId: "q4" });
			manager.cancel({ modelId: "model-2", quantizationId: "q4" });

			await vi.waitFor(() =>
				expect(manager.list().find((entry) => entry.modelId === "model-2")?.status).toBe(
					"cancelled",
				),
			);
			releaseFirst?.();
			await vi.waitFor(() =>
				expect(manager.list().find((entry) => entry.modelId === "model-1")?.status).toBe(
					"completed",
				),
			);
		});

		it("aborts an in-flight URL renewal when a sibling part fails fatally", async () => {
			const bytes = partedBytes();
			let renewalStarted: (() => void) | undefined;
			const waitingForRenewal = new Promise<void>((resolve) => {
				renewalStarted = resolve;
			});
			let renewalAborted = false;
			let urlCalls = 0;
			const resolveDownloadUrl = vi.fn(async (_a: unknown, signal: AbortSignal) => {
				urlCalls += 1;
				if (urlCalls === 1) return "https://example.test/v1";
				renewalStarted?.();
				return new Promise<string>((_resolve, reject) => {
					signal.addEventListener(
						"abort",
						() => {
							renewalAborted = true;
							reject(signal.reason);
						},
						{ once: true },
					);
				});
			});
			const server = rangeServer(bytes, {
				respond: async (request) => {
					if (request.start === 0) return undefined;
					if (request.start === 10) return new Response(null, { status: 401 });
					if (request.start === 20) {
						await waitingForRenewal;
						return new Response(null, { status: 404 });
					}
					return shortRange(bytes, request, 0, "hang");
				},
			});
			const { manager } = await setup(
				{
					fetch: server.fetch,
					resolveDownloadUrl,
					...tenByteParts,
					maxConnectionsPerHost: 4,
				},
				[artifact({}, bytes)],
			);

			await manager.start(partIdentity);
			await waitForStatus(manager, "failed");

			expect(renewalAborted).toBe(true);
		});
	});

	it("records the registered localModelId on completed download entries", async () => {
		const { manager, events } = await setup();

		await manager.start(partIdentity);
		await waitForStatus(manager, "completed");

		expect(manager.list()[0]).toMatchObject({
			status: "completed",
			localModelId: "downloaded-model",
		});
		expect(events.at(-1)).toMatchObject({
			status: "completed",
			localModelId: "downloaded-model",
		});
	});
});
