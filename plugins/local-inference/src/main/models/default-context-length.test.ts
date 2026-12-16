import { describe, expect, it, vi } from "vitest";

import type { LocalInferenceHardwareProfile, LocalModel } from "../../contracts";
import {
	computeDefaultContextLength,
	createDefaultContextLookup,
	DEFAULT_TARGET_CONTEXT_LENGTH,
	effectiveParallelSlots,
	usableMemoryBytes,
} from "./default-context-length";
import type { GgufModelMetadata } from "./gguf";

const GIB = 1024 ** 3;

const appleHardware = (memoryGiB: number): LocalInferenceHardwareProfile => ({
	name: "Apple M4 Max",
	kind: "unified-memory",
	accelerator: "metal",
	memoryTotalBytes: memoryGiB * GIB,
	systemMemoryTotalBytes: memoryGiB * GIB,
	memoryBandwidthGBps: 400,
});

const dedicatedGpu = (vramGiB: number, ramGiB = 32): LocalInferenceHardwareProfile => ({
	name: "RTX 4090",
	kind: "dedicated-gpu",
	accelerator: "cuda",
	memoryTotalBytes: vramGiB * GIB,
	systemMemoryTotalBytes: ramGiB * GIB,
	memoryBandwidthGBps: 1000,
});

// ~5.6 GB Qwen-like 8B GQA model with 262K max context (~36 MiB/1K tokens KV)
const qwenMetadata: GgufModelMetadata = {
	architecture: "qwen3",
	blockCount: 36,
	embeddingLength: 4096,
	headCount: 32,
	headCountKv: 8,
	keyLength: 128,
	valueLength: 128,
	contextLength: 262_144,
	vocabSize: 151_936,
};

// ~24.5 GB hybrid SSM + sparse full-attention Nemotron-like model with 1M max context
const nemotronMetadata: GgufModelMetadata = {
	architecture: "nemotron_h",
	blockCount: 52,
	embeddingLength: 4096,
	headCount: 32,
	headCountKv: 8,
	keyLength: 128,
	valueLength: 128,
	contextLength: 1_048_576,
	fullAttentionInterval: 8,
	ssm: {
		convKernel: 4,
		stateSize: 128,
		groupCount: 8,
		innerSize: 8192,
	},
	vocabSize: 131_072,
};

const sampleModel = (overrides: Partial<LocalModel> = {}): LocalModel => ({
	id: "qwen-3-a1b2c3d4",
	name: "Qwen 3",
	path: "/models/qwen3.gguf",
	available: true,
	addedAt: 1,
	...overrides,
});

describe("default context length sizing", () => {
	it("computes usable memory budgets for Apple Silicon, dedicated GPU, and system RAM", () => {
		// 16 GiB Apple Silicon: min(12 GiB wired, 16 - 8 GiB OS reserve) = 8 GiB
		expect(usableMemoryBytes(appleHardware(16))).toBe(8 * GIB);
		// 36 GiB Apple Silicon: min(27 GiB wired, 36 - 8 GiB OS reserve) = 27 GiB
		expect(usableMemoryBytes(appleHardware(36))).toBe(27 * GIB);
		// 24 GiB dedicated GPU: 24 - 1 GiB margin = 23 GiB
		expect(usableMemoryBytes(dedicatedGpu(24))).toBe(23 * GIB);
		// 16 GiB CPU-only system RAM: 16 - 8 GiB reserve = 8 GiB
		expect(
			usableMemoryBytes({
				name: "x86 CPU",
				kind: "system-memory",
				accelerator: "cpu",
				memoryTotalBytes: 16 * GIB,
				systemMemoryTotalBytes: 16 * GIB,
				memoryBandwidthGBps: 50,
			}),
		).toBe(8 * GIB);
	});

	it("caps 262K Qwen at 131K on roomy machines and steps down on tighter machines", () => {
		const weightBytes = Math.round(5.6 * GIB);
		// 36 layers * 8 kv heads * 256 (K+V) * 2B = 144 KiB/token (~18 GiB at 131K, ~4.5 GiB at 32K, ~1.125 GiB at 8K)
		// 36 GiB Apple Silicon has 27 GiB usable -> fits 131K (~24.7 GiB total), capped below 262K
		expect(
			computeDefaultContextLength({
				metadata: qwenMetadata,
				weightBytes,
				hardware: appleHardware(36),
			}),
		).toBe(DEFAULT_TARGET_CONTEXT_LENGTH);

		// 16 GiB Apple Silicon has 8 GiB usable -> 5.6 GiB weights + ~0.35 GiB compute -> steps down to 8K (~7.5 GiB)
		expect(
			computeDefaultContextLength({
				metadata: qwenMetadata,
				weightBytes,
				hardware: appleHardware(16),
			}),
		).toBe(8_192);

		// 12 GiB dedicated GPU (11 GiB usable) -> fits 32K (~10.9 GiB)
		expect(
			computeDefaultContextLength({
				metadata: qwenMetadata,
				weightBytes,
				hardware: dedicatedGpu(12),
			}),
		).toBe(32_768);
	});

	it("caps 1M Nemotron at 131K when it fits and falls back to 4K when weights exceed budget", () => {
		const weightBytes = Math.round(24.5 * GIB);
		// 64 GiB Apple Silicon (48 GiB usable) -> fits 131K (well below 1M)
		expect(
			computeDefaultContextLength({
				metadata: nemotronMetadata,
				weightBytes,
				hardware: appleHardware(64),
			}),
		).toBe(DEFAULT_TARGET_CONTEXT_LENGTH);

		// 24 GiB GPU (23 GiB usable < 24.5 GiB weights) -> floor at 4,096
		expect(
			computeDefaultContextLength({
				metadata: nemotronMetadata,
				weightBytes,
				hardware: dedicatedGpu(24),
			}),
		).toBe(4_096);
	});

	it("clamps to the model's training context when smaller than 131K", () => {
		expect(
			computeDefaultContextLength({
				metadata: { ...qwenMetadata, contextLength: 32_768 },
				weightBytes: 4 * GIB,
				hardware: appleHardware(64),
			}),
		).toBe(32_768);

		// Non-power-of-two model max context (e.g. 40,960) is respected when it fits
		expect(
			computeDefaultContextLength({
				metadata: { ...qwenMetadata, contextLength: 40_960 },
				weightBytes: 4 * GIB,
				hardware: appleHardware(64),
			}),
		).toBe(40_960);

		// Tiny model with contextLength < 4,096
		expect(
			computeDefaultContextLength({
				metadata: { ...qwenMetadata, contextLength: 2_048 },
				weightBytes: 1 * GIB,
				hardware: appleHardware(16),
			}),
		).toBe(2_048);
	});

	it("resolves effective parallel slots with router CLI > model > recipe flags and defaulting to 4", () => {
		expect(effectiveParallelSlots(sampleModel())).toBe(4);
		expect(
			effectiveParallelSlots(sampleModel(), undefined, {
				title: "Recipe",
				llamaFlags: { parallel: "1" },
			}),
		).toBe(1);
		expect(
			effectiveParallelSlots(
				sampleModel({ settings: { llamaFlags: { parallel: "3" } } }),
				undefined,
				{ title: "Recipe", llamaFlags: { parallel: "1" } },
			),
		).toBe(3);
		expect(
			effectiveParallelSlots(sampleModel({ settings: { llamaFlags: { np: "1" } } }), undefined, {
				title: "Recipe",
				llamaFlags: { parallel: "8" },
			}),
		).toBe(1);
		expect(
			effectiveParallelSlots(
				sampleModel({ settings: { llamaFlags: { parallel: "1" } } }),
				{ llamaFlags: { np: "2" } },
				{ title: "Recipe", llamaFlags: { parallel: "8" } },
			),
		).toBe(2);
		// Multi-line flag values are dropped by launchFlags and must not be parsed as parallel slots.
		expect(
			effectiveParallelSlots(sampleModel({ settings: { llamaFlags: { parallel: "1\nfoo = 2" } } })),
		).toBe(4);
		expect(
			effectiveParallelSlots(sampleModel(), undefined, {
				title: "Recipe",
				llamaFlags: { parallel: "1\nfoo = 2" },
			}),
		).toBe(4);
	});

	it("caches parsed GGUF metadata by path + size + mtime and invalidates on change", async () => {
		const readMetadata = vi.fn(async () => qwenMetadata);
		let mtimeMs = 1000;
		const statFile = vi.fn(async (filePath: string) => ({
			size: filePath.endsWith(".mmproj") ? 1 * GIB : 5 * GIB,
			mtimeMs,
		}));
		const logger = { warn: vi.fn() };
		const lookup = createDefaultContextLookup({
			readHardware: async () => appleHardware(36),
			logger,
			readMetadata,
			statFile,
		});

		const model = sampleModel({
			catalog: {
				modelId: "qwen",
				quantizationId: "q4",
				files: [{ role: "mmproj", path: "/models/qwen.mmproj" }],
			},
		});

		expect(await lookup(model)).toBe(DEFAULT_TARGET_CONTEXT_LENGTH);
		expect(await lookup(model)).toBe(DEFAULT_TARGET_CONTEXT_LENGTH);
		expect(readMetadata).toHaveBeenCalledTimes(1);

		mtimeMs = 2000;
		expect(await lookup(model)).toBe(DEFAULT_TARGET_CONTEXT_LENGTH);
		expect(readMetadata).toHaveBeenCalledTimes(2);
	});

	it("returns undefined and logs once when GGUF parsing fails", async () => {
		const readMetadata = vi.fn(async () => {
			throw new Error("Unexpected end of GGUF file");
		});
		const logger = { warn: vi.fn() };
		const lookup = createDefaultContextLookup({
			readHardware: async () => appleHardware(36),
			logger,
			readMetadata,
			statFile: async () => ({ size: 4, mtimeMs: 100 }),
		});

		expect(await lookup(sampleModel())).toBeUndefined();
		expect(await lookup(sampleModel())).toBeUndefined();
		expect(readMetadata).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it("includes sibling GGUF shards and model.sizeBytes floor in weight sizing", async () => {
		const readMetadata = vi.fn(async () => qwenMetadata);
		const logger = { warn: vi.fn() };

		// Manually imported 3-shard model: each shard is 4 GiB (12 GiB total) on 24 GiB GPU (23 GiB usable).
		// With only shard 1 (4 GiB) it would fit 131K (~22.8 GiB); with all 3 shards (12 GiB) it steps down to 65,536.
		const statShard = vi.fn(async (filePath: string) => {
			if (
				filePath === "/models/qwen-00001-of-00003.gguf" ||
				filePath === "/models/qwen-00002-of-00003.gguf" ||
				filePath === "/models/qwen-00003-of-00003.gguf"
			) {
				return { size: 4 * GIB, mtimeMs: 100 };
			}
			throw new Error(`ENOENT: ${filePath}`);
		});
		const shardLookup = createDefaultContextLookup({
			readHardware: async () => dedicatedGpu(24),
			logger,
			readMetadata,
			statFile: statShard,
		});
		expect(await shardLookup(sampleModel({ path: "/models/qwen-00001-of-00003.gguf" }))).toBe(
			65_536,
		);
		expect(statShard).toHaveBeenCalledWith("/models/qwen-00002-of-00003.gguf");
		expect(statShard).toHaveBeenCalledWith("/models/qwen-00003-of-00003.gguf");

		// Catalog-downloaded model where catalog.files omits shards but model.sizeBytes has the total (12 GiB)
		const floorLookup = createDefaultContextLookup({
			readHardware: async () => dedicatedGpu(24),
			logger,
			readMetadata,
			statFile: async () => ({ size: 4 * GIB, mtimeMs: 100 }),
		});
		expect(await floorLookup(sampleModel({ sizeBytes: 12 * GIB }))).toBe(65_536);
	});
});
