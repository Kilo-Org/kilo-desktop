import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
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
		).resolves.toMatchObject({ status: "downloading", percentage: 0 });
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
});
