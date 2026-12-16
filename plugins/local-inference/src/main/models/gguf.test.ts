import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	estimateContextMemory,
	estimateContextMemoryBytes,
	GGUF_LIMITS,
	GgufFormatError,
	GgufTruncatedError,
	hasRecurrentLayers,
	readGgufModelMetadata,
	readGgufModelMetadataFromFile,
	type GgufByteSource,
	type GgufModelMetadata,
} from "./gguf";

type Entry =
	| { key: string; type: "u32"; value: number }
	| { key: string; type: "u64"; value: bigint }
	| { key: string; type: "string"; value: string }
	| { key: string; type: "u32[]"; value: readonly number[] }
	| { key: string; type: "bool[]"; value: readonly boolean[] }
	| { key: string; type: "string[]"; value: readonly string[] };

const encoder = new TextEncoder();

function buildGguf(
	entries: readonly Entry[],
	options: {
		magic?: number;
		version?: number;
		tensorCount?: bigint;
		kvCountOverride?: bigint;
	} = {},
): Uint8Array {
	const chunks: Uint8Array[] = [];
	const pushU32 = (value: number) => {
		const buf = new Uint8Array(4);
		new DataView(buf.buffer).setUint32(0, value, true);
		chunks.push(buf);
	};
	const pushU64 = (value: bigint) => {
		const buf = new Uint8Array(8);
		new DataView(buf.buffer).setBigUint64(0, value, true);
		chunks.push(buf);
	};
	const pushString = (value: string) => {
		const encoded = encoder.encode(value);
		pushU64(BigInt(encoded.byteLength));
		chunks.push(encoded);
	};

	pushU32(options.magic ?? 0x46554747);
	pushU32(options.version ?? 3);
	pushU64(options.tensorCount ?? 0n);
	pushU64(options.kvCountOverride ?? BigInt(entries.length));

	for (const entry of entries) {
		pushString(entry.key);
		switch (entry.type) {
			case "u32":
				pushU32(4);
				pushU32(entry.value);
				break;
			case "u64":
				pushU32(10);
				pushU64(entry.value);
				break;
			case "string":
				pushU32(8);
				pushString(entry.value);
				break;
			case "u32[]":
				pushU32(9);
				pushU32(4);
				pushU64(BigInt(entry.value.length));
				for (const item of entry.value) pushU32(item);
				break;
			case "bool[]":
				pushU32(9);
				pushU32(7);
				pushU64(BigInt(entry.value.length));
				chunks.push(Uint8Array.from(entry.value, (flag) => (flag ? 1 : 0)));
				break;
			case "string[]":
				pushU32(9);
				pushU32(8);
				pushU64(BigInt(entry.value.length));
				for (const item of entry.value) pushString(item);
				break;
		}
	}

	const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
	const output = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		output.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return output;
}

function memorySource(bytes: Uint8Array): GgufByteSource {
	return {
		size: bytes.byteLength,
		read: async (offset, length) => bytes.subarray(offset, offset + length),
	};
}

describe("gguf header reader and memory estimator", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
	});

	it("parses standard transformer GGUF v3 metadata and skips unwanted keys", async () => {
		const bytes = buildGguf([
			{ key: "general.architecture", type: "string", value: "qwen3" },
			{ key: "general.name", type: "string", value: "Qwen3-8B" },
			{ key: "qwen3.block_count", type: "u32", value: 36 },
			{ key: "qwen3.embedding_length", type: "u32", value: 4096 },
			{ key: "qwen3.context_length", type: "u32", value: 262_144 },
			{ key: "qwen3.attention.head_count", type: "u32", value: 32 },
			{ key: "qwen3.attention.head_count_kv", type: "u32", value: 8 },
			{ key: "qwen3.attention.key_length", type: "u32", value: 128 },
			{ key: "qwen3.attention.value_length", type: "u32", value: 128 },
			{ key: "tokenizer.ggml.tokens", type: "string[]", value: ["a", "b", "c", "d"] },
			{ key: "tokenizer.chat_template", type: "string", value: "{{ messages }}" },
		]);

		const metadata = await readGgufModelMetadata(memorySource(bytes));
		expect(metadata).toEqual({
			architecture: "qwen3",
			blockCount: 36,
			embeddingLength: 4096,
			headCount: 32,
			headCountKv: 8,
			keyLength: 128,
			valueLength: 128,
			contextLength: 262_144,
			vocabSize: 4,
		});
	});

	it("parses SWA periodic pattern and per-layer head_count_kv", async () => {
		const bytes = buildGguf(
			[
				{ key: "general.architecture", type: "string", value: "gemma4" },
				{ key: "gemma4.block_count", type: "u32", value: 6 },
				{ key: "gemma4.embedding_length", type: "u32", value: 2048 },
				{ key: "gemma4.context_length", type: "u32", value: 131_072 },
				{ key: "gemma4.attention.head_count", type: "u32", value: 16 },
				{ key: "gemma4.attention.head_count_kv", type: "u32[]", value: [4, 4, 4, 4, 4, 8] },
				{ key: "gemma4.attention.sliding_window", type: "u32", value: 1024 },
				{ key: "gemma4.attention.sliding_window_pattern", type: "u32", value: 3 },
				{ key: "gemma4.attention.key_length_swa", type: "u32", value: 64 },
				{ key: "gemma4.attention.value_length_swa", type: "u32", value: 64 },
			],
			{ version: 2 },
		);

		const metadata = await readGgufModelMetadata(memorySource(bytes));
		expect(metadata.slidingWindow).toBe(1024);
		expect(metadata.slidingWindowLayers).toEqual([true, true, false, true, true, false]);
		expect(metadata.headCountKv).toEqual([4, 4, 4, 4, 4, 8]);
		expect(metadata.keyLength).toBe(128);
		expect(metadata.keyLengthSwa).toBe(64);
	});

	it("parses hybrid SSM/attention metadata and classifies recurrent layers", async () => {
		const bytes = buildGguf([
			{ key: "general.architecture", type: "string", value: "nemotron_h" },
			{ key: "nemotron_h.block_count", type: "u32", value: 8 },
			{ key: "nemotron_h.embedding_length", type: "u32", value: 4096 },
			{ key: "nemotron_h.context_length", type: "u32", value: 1_048_576 },
			{ key: "nemotron_h.full_attention_interval", type: "u32", value: 4 },
			{ key: "nemotron_h.attention.head_count", type: "u32", value: 32 },
			{ key: "nemotron_h.attention.head_count_kv", type: "u32", value: 8 },
			{ key: "nemotron_h.ssm.conv_kernel", type: "u32", value: 4 },
			{ key: "nemotron_h.ssm.state_size", type: "u32", value: 128 },
			{ key: "nemotron_h.ssm.group_count", type: "u32", value: 8 },
			{ key: "nemotron_h.ssm.inner_size", type: "u32", value: 8192 },
		]);

		const metadata = await readGgufModelMetadata(memorySource(bytes));
		expect(metadata.fullAttentionInterval).toBe(4);
		expect(metadata.ssm).toEqual({
			convKernel: 4,
			stateSize: 128,
			groupCount: 8,
			innerSize: 8192,
		});
		expect(hasRecurrentLayers(metadata)).toBe(true);

		const estimate = estimateContextMemory(metadata, 32_768, { parallel: 4 });
		// 2 full-attention layers (layers 3 and 7), 6 recurrent layers
		expect(estimate.kvBytes).toBe(2 * 8 * (128 + 128) * 2 * 32_768);
		expect(estimate.swaBytes).toBe(0);
		expect(estimate.recurrentBytes).toBe(6 * ((4 - 1) * (8192 + 2 * 8 * 128) + 128 * 8192) * 4 * 4);
		expect(estimate.computeBytes).toBeGreaterThan(0);
		expect(estimateContextMemoryBytes(metadata, 32_768, { parallel: 4 })).toBe(
			estimate.kvBytes + estimate.swaBytes + estimate.recurrentBytes + estimate.computeBytes,
		);
	});

	it("rejects invalid magic, unsupported versions, truncated files, and oversized kv counts", async () => {
		await expect(
			readGgufModelMetadata(memorySource(buildGguf([], { magic: 0x12345678 }))),
		).rejects.toThrow(GgufFormatError);

		await expect(
			readGgufModelMetadata(memorySource(buildGguf([], { version: 1 }))),
		).rejects.toThrow(GgufFormatError);

		await expect(
			readGgufModelMetadata(memorySource(new Uint8Array([0x47, 0x47, 0x55, 0x46]))),
		).rejects.toThrow(GgufTruncatedError);

		await expect(
			readGgufModelMetadata(memorySource(buildGguf([], { kvCountOverride: 100_000n }))),
		).rejects.toThrow(GgufFormatError);

		await expect(
			readGgufModelMetadata(
				memorySource(
					buildGguf([
						{ key: "general.architecture", type: "string", value: "llama" },
						{ key: "llama.block_count", type: "u32", value: GGUF_LIMITS.maxBlockCount + 1 },
						{ key: "llama.embedding_length", type: "u32", value: 4096 },
						{ key: "llama.attention.head_count", type: "u32", value: 32 },
					]),
				),
			),
		).rejects.toThrow(GgufFormatError);
	});

	it("skips string arrays spanning multiple read chunks without losing vocabSize", async () => {
		const token = "x".repeat(4096);
		const tokenCount = 300; // > 1.2 MiB, crosses the 1 MiB readChunkBytes boundary
		const bytes = buildGguf([
			{ key: "general.architecture", type: "string", value: "llama" },
			{ key: "llama.block_count", type: "u32", value: 32 },
			{ key: "llama.embedding_length", type: "u32", value: 4096 },
			{ key: "llama.attention.head_count", type: "u32", value: 32 },
			{
				key: "tokenizer.ggml.tokens",
				type: "string[]",
				value: Array.from({ length: tokenCount }, () => token),
			},
			{ key: "llama.context_length", type: "u32", value: 65_536 },
		]);

		const metadata = await readGgufModelMetadata(memorySource(bytes));
		expect(metadata.vocabSize).toBe(tokenCount);
		expect(metadata.contextLength).toBe(65_536);
	});

	it("reads metadata from a real GGUF file on disk", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-gguf-"));
		tempDirs.push(dir);
		const filePath = path.join(dir, "model.gguf");
		const bytes = buildGguf([
			{ key: "general.architecture", type: "string", value: "llama" },
			{ key: "llama.block_count", type: "u32", value: 32 },
			{ key: "llama.embedding_length", type: "u32", value: 4096 },
			{ key: "llama.context_length", type: "u32", value: 131_072 },
			{ key: "llama.attention.head_count", type: "u32", value: 32 },
			{ key: "llama.attention.head_count_kv", type: "u32", value: 8 },
		]);
		await writeFile(filePath, bytes);

		const metadata = await readGgufModelMetadataFromFile(filePath);
		expect(metadata).toMatchObject<Partial<GgufModelMetadata>>({
			architecture: "llama",
			blockCount: 32,
			contextLength: 131_072,
			headCountKv: 8,
		});
	});
});
