import { describe, expect, it, vi } from "vitest";

import type { ModelCatalogSource } from "../../contracts";
import { ModelCatalogService } from "./ModelCatalogService";
import { catalogModel } from "../test-catalog";

const hardware = async () => ({
	name: "Test machine",
	kind: "unified-memory" as const,
	accelerator: "metal" as const,
	memoryTotalBytes: 32 * 1024 ** 3,
	systemMemoryTotalBytes: 32 * 1024 ** 3,
	memoryBandwidthGBps: 100,
});

function source(models = [catalogModel()]): ModelCatalogSource & {
	list: ReturnType<typeof vi.fn<ModelCatalogSource["list"]>>;
	downloadUrl: ReturnType<typeof vi.fn<ModelCatalogSource["downloadUrl"]>>;
} {
	return {
		access: () => ({ status: "signed-in", accountKey: "account" }),
		list: vi.fn(async () => ({ models, total: models.length })),
		downloadUrl: vi.fn(async () => "https://downloads.test/model.gguf"),
	};
}

describe("ModelCatalogService", () => {
	it("resolves downloads from its last catalog until it is invalidated", async () => {
		const catalogSource = source();
		const service = new ModelCatalogService(
			() => ({ key: "test/catalog", source: catalogSource }),
			hardware,
		);
		const catalog = await service.list();
		const identity = {
			modelId: catalog.models[0]!.id,
			quantizationId: catalog.models[0]!.quantizations[0]!.id,
		};

		await expect(service.resolveArtifact(identity)).resolves.toMatchObject(identity);
		expect(catalogSource.list).toHaveBeenCalledTimes(1);

		service.invalidate();
		await expect(service.resolveArtifact(identity)).resolves.toMatchObject(identity);
		expect(catalogSource.list).toHaveBeenCalledTimes(2);
	});

	it("carries the model's context window into the artifact and its cached snapshot", async () => {
		const unknown = catalogModel({ id: "unknown", contextWindowSize: 0 });
		const service = new ModelCatalogService(
			() => ({ key: "test/catalog", source: source([catalogModel(), unknown]) }),
			hardware,
		);
		expect(service.cachedContextWindow(undefined, "llama")).toBeUndefined();

		await expect(
			service.resolveArtifact({ modelId: "llama", quantizationId: "llama-q4" }),
		).resolves.toMatchObject({ contextWindowSize: 131_072 });
		expect(service.cachedContextWindow(undefined, "llama")).toBe(131_072);
		expect(service.cachedContextWindow("test/catalog", "unknown")).toBeUndefined();
		expect(service.cachedContextWindow(undefined, "missing")).toBeUndefined();
	});

	describe("overlapping reads", () => {
		/** A source whose reads resolve when the test says, each with its own context window. */
		function deferredSource() {
			const reads: Array<(contextWindowSize: number) => void> = [];
			const catalogSource = source();
			catalogSource.list.mockImplementation(
				() =>
					new Promise((resolve) =>
						reads.push((contextWindowSize) => {
							const models = [catalogModel({ contextWindowSize })];
							resolve({ models, total: models.length });
						}),
					),
			);
			const service = new ModelCatalogService(
				() => ({ key: "test/catalog", source: catalogSource }),
				hardware,
			);
			return { service, reads };
		}

		it("keeps the newest read's snapshot when an older one finishes last", async () => {
			const { service, reads } = deferredSource();
			const older = service.list();
			const newer = service.list();

			reads[1]!(8192);
			await newer;
			reads[0]!(131_072);
			await older;

			expect(service.cachedContextWindow(undefined, "llama")).toBe(8192);
		});

		it("drops a read that was in flight when the catalog was invalidated", async () => {
			const { service, reads } = deferredSource();
			const stale = service.list();

			service.invalidate("test/catalog");
			reads[0]!(131_072);
			await stale;

			expect(service.cachedContextWindow(undefined, "llama")).toBeUndefined();
		});
	});

	it("refuses a quantization the catalog no longer offers, or that does not fit", async () => {
		const huge = catalogModel({
			id: "huge",
			numParameters: 400_000_000_000,
			quantizations: [
				{ id: "huge-q8", method: "Q8_0", sizeBytes: 400_000_000_000, sha256: "b".repeat(64) },
			],
		});
		const service = new ModelCatalogService(
			() => ({ key: "test/catalog", source: source([catalogModel(), huge]) }),
			hardware,
		);

		await expect(
			service.resolveArtifact({ modelId: "llama", quantizationId: "missing" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			service.resolveArtifact({ modelId: "huge", quantizationId: "huge-q8" }),
		).rejects.toMatchObject({ code: "BUSINESS" });
	});

	it("recommends the catalog's models that suit this machine, best first", async () => {
		const quantization = (id: string) => [
			{ id, method: "Q4_K_M", sizeBytes: 1_000_000_000, sha256: "a".repeat(64) },
		];
		const models = [
			catalogModel({
				id: "tiny",
				name: "Tiny 1B",
				numParameters: 1_000_000_000,
				quantizations: quantization("tiny-q4"),
			}),
			catalogModel({
				id: "best",
				name: "Qwen3.8-27B",
				numParameters: 27_000_000_000,
				quantizations: quantization("best-q4"),
			}),
			catalogModel({
				id: "too-big",
				name: "Huge 900B",
				numParameters: 900_000_000_000,
				quantizations: quantization("too-big-q4"),
			}),
		];
		const service = new ModelCatalogService(
			() => ({ key: "test/catalog", source: source(models) }),
			hardware,
		);

		const { coding, small } = await service.recommend("test/catalog");

		expect(coding.map((entry) => entry.model.id)).toEqual(["best", "tiny"]);
		expect(coding[0]).toMatchObject({
			quantizationId: "best-q4",
			fit: "tight-fit",
			fitLabel: "Tight Fit",
			tokensPerSecond: { min: expect.any(Number), max: expect.any(Number) },
		});
		expect(small.map((entry) => entry.model.id)).toEqual(["tiny"]);
	});

	it("asks the catalog for the chosen quantization's download URL", async () => {
		const catalogSource = source();
		const service = new ModelCatalogService(
			() => ({ key: "test/catalog", source: catalogSource }),
			hardware,
		);
		const artifact = await service.resolveArtifact({
			modelId: "llama",
			quantizationId: "llama-q4",
		});
		const signal = new AbortController().signal;

		await expect(service.downloadUrl(artifact, signal)).resolves.toBe(
			"https://downloads.test/model.gguf",
		);
		expect(catalogSource.downloadUrl).toHaveBeenCalledWith(
			{ source: "test/catalog", modelId: "llama", quantizationId: "llama-q4" },
			signal,
		);
	});

	it("keeps each catalog's snapshot apart and resolves artifacts from the named one", async () => {
		const first = source([catalogModel()]);
		const second = source([catalogModel({ id: "nemotron", name: "Nemotron" })]);
		const entries = { "test/first": first, "test/second": second } as const;
		const service = new ModelCatalogService((key) => {
			const resolved = (key ?? "test/first") as keyof typeof entries;
			const entry = entries[resolved];
			return entry ? { key: resolved, source: entry } : null;
		}, hardware);

		await expect(service.list("test/second")).resolves.toMatchObject({
			models: [{ id: "nemotron" }],
		});
		await expect(
			service.resolveArtifact({
				source: "test/second",
				modelId: "nemotron",
				quantizationId: "llama-q4",
			}),
		).resolves.toMatchObject({ source: "test/second", modelId: "nemotron", files: [] });
		await expect(
			service.resolveArtifact({ modelId: "nemotron", quantizationId: "llama-q4" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(service.list("test/missing")).rejects.toMatchObject({ code: "UNAVAILABLE" });
	});

	it("carries the model's tool-calling capability into the artifact, only when stated", async () => {
		const noTools = catalogModel({
			id: "gemma",
			capabilities: { chat: true, embedding: false, vision: false, toolCalling: false },
		});
		const unknown = catalogModel({
			id: "nemotron",
			capabilities: { chat: true, embedding: false, vision: false },
		});
		const service = new ModelCatalogService(
			() => ({ key: "test/catalog", source: source([catalogModel(), noTools, unknown]) }),
			hardware,
		);

		await expect(
			service.resolveArtifact({ modelId: "llama", quantizationId: "llama-q4" }),
		).resolves.toMatchObject({ toolCalling: true });
		await expect(
			service.resolveArtifact({ modelId: "gemma", quantizationId: "llama-q4" }),
		).resolves.toMatchObject({ toolCalling: false });
		const artifact = await service.resolveArtifact({
			modelId: "nemotron",
			quantizationId: "llama-q4",
		});
		expect(artifact).not.toHaveProperty("toolCalling");
	});

	it("finds a model in a catalog it has already read, without reading it again", async () => {
		const catalogSource = source();
		const service = new ModelCatalogService(
			(key) => (key === "test/other" ? null : { key: "test/catalog", source: catalogSource }),
			hardware,
		);

		expect(service.cachedModel(undefined, "llama")).toBeUndefined();
		await service.list();

		expect(service.cachedModel(undefined, "llama")).toMatchObject({ id: "llama" });
		expect(service.cachedModel("test/catalog", "missing")).toBeUndefined();
		expect(service.cachedModel("test/other", "llama")).toBeUndefined();
		expect(catalogSource.list).toHaveBeenCalledTimes(1);
	});

	it.each([
		["that catalog", "test/catalog"],
		["every catalog", undefined],
	])(
		"neither keeps nor reports a read that finishes after %s is invalidated",
		async (_label, invalidatedKey) => {
			const catalogSource = source();
			let finishStaleRead!: (list: Awaited<ReturnType<ModelCatalogSource["list"]>>) => void;
			catalogSource.list.mockReturnValueOnce(
				new Promise((resolve) => {
					finishStaleRead = resolve;
				}),
			);
			const onRead = vi.fn();
			const service = new ModelCatalogService(
				() => ({ key: "test/catalog", source: catalogSource }),
				hardware,
				onRead,
			);

			const staleRead = service.list();
			service.invalidate(invalidatedKey);
			catalogSource.list.mockResolvedValueOnce({
				models: [catalogModel({ id: "nemotron" })],
				total: 1,
			});
			await service.list();
			finishStaleRead({ models: [catalogModel()], total: 1 });
			await staleRead;

			expect(service.cachedModel(undefined, "nemotron")).toMatchObject({ id: "nemotron" });
			expect(service.cachedModel(undefined, "llama")).toBeUndefined();
			expect(onRead).toHaveBeenCalledTimes(1);
			expect(onRead).toHaveBeenCalledWith(
				"test/catalog",
				expect.objectContaining({ models: [expect.objectContaining({ id: "nemotron" })] }),
			);
		},
	);

	it("is unavailable without a catalog", async () => {
		const service = new ModelCatalogService(() => null, hardware);
		const unavailable = { code: "UNAVAILABLE", message: "No model catalog is available." };

		await expect(service.list()).rejects.toMatchObject(unavailable);
		await expect(
			service.downloadUrl(
				{
					modelId: "llama",
					quantizationId: "llama-q4",
					modelName: "Llama",
					publisher: "Meta",
					quantization: "Q4_K_M",
					sizeBytes: 1,
					sha256: "a".repeat(64),
				},
				new AbortController().signal,
			),
		).rejects.toMatchObject(unavailable);
	});
});
