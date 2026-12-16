/*---------------------------------------------------------------------------------------------
 *  Adapted from Visual Studio Code:
 *  src/vs/platform/agentHost/node/copilot/localModelBridge/shim/gguf.ts
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { open } from "node:fs/promises";

/** Random-access bytes of a GGUF file. */
export interface GgufByteSource {
	readonly size: number;
	/** Reads up to `length` bytes at `offset`; may return fewer at end of file. */
	read(offset: number, length: number): Promise<Uint8Array>;
}

/** `ssm.*` sizes of a recurrent layer. */
export interface GgufRecurrentState {
	readonly convKernel: number;
	readonly stateSize: number;
	readonly groupCount: number;
	readonly innerSize: number;
}

/** Architecture facts used for context memory estimation. */
export interface GgufModelMetadata {
	readonly architecture: string;
	readonly blockCount: number;
	readonly embeddingLength: number;
	readonly headCount: number;
	/** Scalar, or one value per layer. */
	readonly headCountKv: number | readonly number[];
	readonly keyLength: number;
	readonly valueLength: number;
	/** Training context length, when present. */
	readonly contextLength?: number;
	/** `attention.sliding_window`: the window of the sliding-window-attention (SWA) layers. */
	readonly slidingWindow?: number;
	/**
	 * Per layer, whether it uses sliding-window attention (from `attention.sliding_window_pattern`);
	 * absent when no SWA layer is known, so every attention layer counts as full attention.
	 */
	readonly slidingWindowLayers?: readonly boolean[];
	/** `attention.key_length_swa` / `attention.value_length_swa`, when SWA layers differ. */
	readonly keyLengthSwa?: number;
	readonly valueLengthSwa?: number;
	/** `full_attention_interval`: hybrid models where only every `n`-th layer has attention; the others are recurrent. */
	readonly fullAttentionInterval?: number;
	/** Recurrent (SSM / gated delta net) state sizes, from `ssm.*`. */
	readonly ssm?: GgufRecurrentState;
	/** Number of tokens in the vocabulary (`tokenizer.ggml.tokens`). */
	readonly vocabSize?: number;
}

export class GgufFormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GgufFormatError";
	}
}

/** The bytes ended before the value being read. */
export class GgufTruncatedError extends GgufFormatError {
	constructor() {
		super("Unexpected end of GGUF file");
		this.name = "GgufTruncatedError";
	}
}

/** Caps applied while reading a header against hostile or corrupt files. */
export const GGUF_LIMITS = {
	maxHeaderBytes: 64 * 1024 * 1024,
	maxKeyValueCount: 65_536,
	maxKeyBytes: 1024,
	maxStringBytes: 4 * 1024 * 1024,
	maxArrayLength: 16 * 1024 * 1024,
	maxBlockCount: 4096,
	readChunkBytes: 1024 * 1024,
} as const;

const GGUF_MAGIC = 0x46554747; // 'GGUF' little endian

const GGUF_TYPE = {
	Uint8: 0,
	Int8: 1,
	Uint16: 2,
	Int16: 3,
	Uint32: 4,
	Int32: 5,
	Float32: 6,
	Bool: 7,
	String: 8,
	Array: 9,
	Uint64: 10,
	Int64: 11,
	Float64: 12,
} as const;

const FIXED_SIZES: Readonly<Record<number, number>> = {
	[GGUF_TYPE.Uint8]: 1,
	[GGUF_TYPE.Int8]: 1,
	[GGUF_TYPE.Bool]: 1,
	[GGUF_TYPE.Uint16]: 2,
	[GGUF_TYPE.Int16]: 2,
	[GGUF_TYPE.Uint32]: 4,
	[GGUF_TYPE.Int32]: 4,
	[GGUF_TYPE.Float32]: 4,
	[GGUF_TYPE.Uint64]: 8,
	[GGUF_TYPE.Int64]: 8,
	[GGUF_TYPE.Float64]: 8,
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

class BoundedReader {
	readonly #source: GgufByteSource;
	#buffer: Uint8Array = new Uint8Array(0);
	#bufferView: DataView = new DataView(this.#buffer.buffer, 0, 0);
	#bufferStart = 0;
	position = 0;

	constructor(source: GgufByteSource) {
		this.#source = source;
	}

	async #ensure(length: number): Promise<void> {
		const end = this.position + length;
		if (end > GGUF_LIMITS.maxHeaderBytes) {
			throw new GgufFormatError("GGUF header exceeds the size cap");
		}
		if (end > this.#source.size) {
			throw new GgufTruncatedError();
		}
		if (this.position >= this.#bufferStart && end <= this.#bufferStart + this.#buffer.byteLength) {
			return;
		}
		const readLength = Math.max(length, GGUF_LIMITS.readChunkBytes);
		const bytes = await this.#source.read(
			this.position,
			Math.min(readLength, this.#source.size - this.position),
		);
		if (bytes.byteLength < length) {
			throw new GgufTruncatedError();
		}
		this.#buffer = bytes;
		this.#bufferView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.#bufferStart = this.position;
	}

	async #view(length: number): Promise<DataView> {
		await this.#ensure(length);
		const offset = this.position - this.#bufferStart;
		this.position += length;
		return new DataView(this.#buffer.buffer, this.#buffer.byteOffset + offset, length);
	}

	async u32(): Promise<number> {
		return (await this.#view(4)).getUint32(0, true);
	}

	async u64(): Promise<number> {
		const value = (await this.#view(8)).getBigUint64(0, true);
		if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
			throw new GgufFormatError("GGUF integer out of range");
		}
		return Number(value);
	}

	async scalar(type: number): Promise<number | boolean> {
		const size = FIXED_SIZES[type];
		if (size === undefined) {
			throw new GgufFormatError(`Unknown GGUF scalar type ${String(type)}`);
		}
		const view = await this.#view(size);
		switch (type) {
			case GGUF_TYPE.Uint8:
				return view.getUint8(0);
			case GGUF_TYPE.Int8:
				return view.getInt8(0);
			case GGUF_TYPE.Bool:
				return view.getUint8(0) !== 0;
			case GGUF_TYPE.Uint16:
				return view.getUint16(0, true);
			case GGUF_TYPE.Int16:
				return view.getInt16(0, true);
			case GGUF_TYPE.Uint32:
				return view.getUint32(0, true);
			case GGUF_TYPE.Int32:
				return view.getInt32(0, true);
			case GGUF_TYPE.Float32:
				return view.getFloat32(0, true);
			case GGUF_TYPE.Float64:
				return view.getFloat64(0, true);
			case GGUF_TYPE.Uint64:
			case GGUF_TYPE.Int64: {
				const value =
					type === GGUF_TYPE.Uint64 ? view.getBigUint64(0, true) : view.getBigInt64(0, true);
				if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
					throw new GgufFormatError("GGUF integer out of range");
				}
				return Number(value);
			}
		}
		throw new GgufFormatError(`Unknown GGUF scalar type ${String(type)}`);
	}

	async string(maxBytes: number): Promise<string> {
		const length = await this.u64();
		if (length > maxBytes) {
			throw new GgufFormatError("GGUF string exceeds the size cap");
		}
		await this.#ensure(length);
		const offset = this.position - this.#bufferStart;
		this.position += length;
		return utf8Decoder.decode(this.#buffer.subarray(offset, offset + length));
	}

	async skipString(): Promise<void> {
		const length = await this.u64();
		if (length > GGUF_LIMITS.maxStringBytes) {
			throw new GgufFormatError("GGUF string exceeds the size cap");
		}
		this.skip(length);
	}

	/**
	 * Skips `count` sequential length-prefixed strings, reading length prefixes synchronously
	 * from the cached chunk view and only awaiting `#ensure(8)` across chunk boundaries.
	 */
	async skipStringArray(count: number): Promise<void> {
		let bufferEnd = this.#bufferStart + this.#buffer.byteLength;
		for (let i = 0; i < count; i += 1) {
			if (this.position < this.#bufferStart || this.position + 8 > bufferEnd) {
				// Sequential cursor reads only refill when crossing a chunk boundary.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await this.#ensure(8);
				bufferEnd = this.#bufferStart + this.#buffer.byteLength;
			}
			const offset = this.position - this.#bufferStart;
			const low = this.#bufferView.getUint32(offset, true);
			const high = this.#bufferView.getUint32(offset + 4, true);
			this.position += 8;
			if (high > 0x1f_ffff) {
				throw new GgufFormatError("GGUF integer out of range");
			}
			if (high !== 0 || low > GGUF_LIMITS.maxStringBytes) {
				throw new GgufFormatError("GGUF string exceeds the size cap");
			}
			this.skip(low);
		}
	}

	skip(length: number): void {
		if (this.position + length > GGUF_LIMITS.maxHeaderBytes) {
			throw new GgufFormatError("GGUF header exceeds the size cap");
		}
		if (this.position + length > this.#source.size) {
			throw new GgufTruncatedError();
		}
		this.position += length;
	}
}

/** A kept string array: only its length (its strings are skipped, never materialized). */
class GgufStringArray {
	readonly length: number;
	constructor(length: number) {
		this.length = length;
	}
}

type GgufValue = number | boolean | string | readonly number[] | GgufStringArray | undefined;

/** A llama.cpp architecture name; may contain hyphens (`gpt-oss`, `command-r`, `qwen35`). */
const ARCHITECTURE_NAME = "[a-z0-9][a-z0-9_-]{0,63}";
const ARCHITECTURE_REGEX = new RegExp(`^${ARCHITECTURE_NAME}$`);
const WANTED_ARCHITECTURE_KEY = new RegExp(
	`^${ARCHITECTURE_NAME}\\.(block_count|embedding_length|context_length|full_attention_interval|attention\\.(head_count|head_count_kv|key_length|value_length|key_length_swa|value_length_swa|sliding_window|sliding_window_pattern)|ssm\\.(conv_kernel|state_size|group_count|inner_size))$`,
);
const TOKENS_KEY = "tokenizer.ggml.tokens";

function isWantedKey(key: string): boolean {
	return key === "general.architecture" || key === TOKENS_KEY || WANTED_ARCHITECTURE_KEY.test(key);
}

async function readValue(reader: BoundedReader, type: number, keep: boolean): Promise<GgufValue> {
	if (type === GGUF_TYPE.String) {
		if (keep) {
			return reader.string(GGUF_LIMITS.maxStringBytes);
		}
		await reader.skipString();
		return undefined;
	}
	if (type === GGUF_TYPE.Array) {
		const elementType = await reader.u32();
		const count = await reader.u64();
		if (count > GGUF_LIMITS.maxArrayLength) {
			throw new GgufFormatError("GGUF array exceeds the length cap");
		}
		if (elementType === GGUF_TYPE.String) {
			await reader.skipStringArray(count);
			return keep ? new GgufStringArray(count) : undefined;
		}
		const size = FIXED_SIZES[elementType];
		if (size === undefined) {
			throw new GgufFormatError("Unsupported GGUF array element type");
		}
		if (!keep || count > 4096) {
			reader.skip(size * count);
			return undefined;
		}
		const values: number[] = [];
		for (let i = 0; i < count; i += 1) {
			// Sequential cursor reads from BoundedReader's buffered chunk.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			const value = await reader.scalar(elementType);
			values.push(typeof value === "boolean" ? Number(value) : value);
		}
		return values;
	}
	if (FIXED_SIZES[type] === undefined) {
		throw new GgufFormatError(`Unknown GGUF value type ${String(type)}`);
	}
	const value = await reader.scalar(type);
	return keep ? value : undefined;
}

function positiveInteger(value: GgufValue): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Magic, version (2 or 3) and tensor count; returns the metadata key/value count. */
async function readPreamble(reader: BoundedReader): Promise<number> {
	if ((await reader.u32()) !== GGUF_MAGIC) {
		throw new GgufFormatError("Not a GGUF file");
	}
	const version = await reader.u32();
	if (version !== 2 && version !== 3) {
		throw new GgufFormatError(`Unsupported GGUF version ${String(version)}`);
	}
	await reader.u64(); // tensor count
	const kvCount = await reader.u64();
	if (kvCount > GGUF_LIMITS.maxKeyValueCount) {
		throw new GgufFormatError("GGUF metadata count exceeds the cap");
	}
	return kvCount;
}

/**
 * Which layers use sliding-window attention: a per-layer bool array (`true` is SWA; layers past
 * its end are full attention), or llama.cpp's period `n` (`il % n < n - 1`, so every `n`-th layer
 * is full). Anything else is unknown (`undefined`).
 */
function readSlidingWindowLayers(
	pattern: GgufValue,
	blockCount: number,
): readonly boolean[] | undefined {
	if (Array.isArray(pattern)) {
		return Array.from(
			{ length: blockCount },
			(_, layer) => layer < pattern.length && pattern[layer] !== 0,
		);
	}
	const period = positiveInteger(pattern);
	return period
		? Array.from({ length: blockCount }, (_, layer) => layer % period < period - 1)
		: undefined;
}

/**
 * Reads the KV-cache-relevant metadata from a GGUF header (v2 or v3); throws `GgufFormatError`
 * for malformed, oversized, or incomplete headers.
 */
export async function readGgufModelMetadata(source: GgufByteSource): Promise<GgufModelMetadata> {
	const reader = new BoundedReader(source);
	const kvCount = await readPreamble(reader);
	const values = new Map<string, GgufValue>();
	for (let i = 0; i < kvCount; i += 1) {
		// GGUF KV entries are variable-length and must be parsed sequentially.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const key = await reader.string(GGUF_LIMITS.maxKeyBytes);
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const type = await reader.u32();
		const keep = isWantedKey(key);
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const value = await readValue(reader, type, keep);
		if (keep) {
			values.set(key, value);
		}
	}

	const architecture = values.get("general.architecture");
	if (typeof architecture !== "string" || !ARCHITECTURE_REGEX.test(architecture)) {
		throw new GgufFormatError("GGUF header has no valid general.architecture");
	}
	const get = (suffix: string) => values.get(`${architecture}.${suffix}`);
	const blockCount = positiveInteger(get("block_count"));
	const embeddingLength = positiveInteger(get("embedding_length"));
	const headCount = positiveInteger(get("attention.head_count"));
	if (!blockCount || blockCount > GGUF_LIMITS.maxBlockCount || !embeddingLength || !headCount) {
		throw new GgufFormatError(
			"GGUF header has invalid or missing block_count, embedding_length or attention.head_count",
		);
	}
	const rawHeadCountKv = get("attention.head_count_kv");
	let headCountKv: number | readonly number[] = headCount;
	if (Array.isArray(rawHeadCountKv)) {
		if (rawHeadCountKv.some((value) => !Number.isSafeInteger(value) || value < 0)) {
			throw new GgufFormatError("GGUF head_count_kv array is invalid");
		}
		headCountKv = rawHeadCountKv;
	} else if (rawHeadCountKv !== undefined) {
		const scalar = positiveInteger(rawHeadCountKv);
		if (!scalar) {
			throw new GgufFormatError("GGUF head_count_kv is invalid");
		}
		headCountKv = scalar;
	}
	const defaultHeadLength = Math.floor(embeddingLength / headCount);
	const contextLength = positiveInteger(get("context_length"));
	const slidingWindow = positiveInteger(get("attention.sliding_window"));
	const slidingWindowLayers = slidingWindow
		? readSlidingWindowLayers(get("attention.sliding_window_pattern"), blockCount)
		: undefined;
	const keyLengthSwa = positiveInteger(get("attention.key_length_swa"));
	const valueLengthSwa = positiveInteger(get("attention.value_length_swa"));
	const fullAttentionInterval = positiveInteger(get("full_attention_interval"));
	const convKernel = positiveInteger(get("ssm.conv_kernel"));
	const stateSize = positiveInteger(get("ssm.state_size"));
	const innerSize = positiveInteger(get("ssm.inner_size"));
	const groupCount = positiveInteger(get("ssm.group_count")) ?? 0;
	const tokens = values.get(TOKENS_KEY);
	const vocabSize = tokens instanceof GgufStringArray ? positiveInteger(tokens.length) : undefined;

	return {
		architecture,
		blockCount,
		embeddingLength,
		headCount,
		headCountKv,
		keyLength: positiveInteger(get("attention.key_length")) ?? defaultHeadLength,
		valueLength: positiveInteger(get("attention.value_length")) ?? defaultHeadLength,
		...(contextLength ? { contextLength } : {}),
		...(slidingWindow && slidingWindowLayers ? { slidingWindow, slidingWindowLayers } : {}),
		...(keyLengthSwa ? { keyLengthSwa } : {}),
		...(valueLengthSwa ? { valueLengthSwa } : {}),
		...(fullAttentionInterval ? { fullAttentionInterval } : {}),
		...(convKernel && stateSize && innerSize
			? { ssm: { convKernel, stateSize, groupCount, innerSize } }
			: {}),
		...(vocabSize ? { vocabSize } : {}),
	};
}

/** How a layer's cache behaves: grows with context, bounded by window, fixed recurrent state, or absent. */
type GgufLayerKind = "full" | "swa" | "recurrent" | "none";

/** llama.cpp pads KV cache sizes to 256 cells. */
const KV_CELL_PADDING = 256;
/** llama.cpp's default `--ubatch-size`. */
export const LLAMA_DEFAULT_UBATCH = 512;
/** Vocabulary assumed when the header has none (conservative: larger than common vocabularies). */
const DEFAULT_VOCAB_SIZE = 262_144;
/** Activation rows per ubatch token in the compute-buffer estimate, in units of `embedding_length` f32 values. */
const COMPUTE_ACTIVATION_ROWS = 8;
const F32_BYTES = 4;

function padCells(cells: number): number {
	return Math.ceil(cells / KV_CELL_PADDING) * KV_CELL_PADDING;
}

function headsPerLayer(metadata: GgufModelMetadata): readonly number[] {
	const heads = metadata.headCountKv;
	if (typeof heads === "number") {
		return new Array<number>(metadata.blockCount).fill(heads);
	}
	return heads.length === metadata.blockCount
		? heads
		: new Array<number>(metadata.blockCount).fill(Math.max(0, ...heads));
}

function layerKinds(metadata: GgufModelMetadata): GgufLayerKind[] {
	const heads = headsPerLayer(metadata);
	return heads.map((count, layer): GgufLayerKind => {
		const recurrent = metadata.fullAttentionInterval
			? (layer + 1) % metadata.fullAttentionInterval !== 0
			: count === 0 && Boolean(metadata.ssm);
		if (recurrent) {
			return metadata.ssm ? "recurrent" : "none";
		}
		if (count === 0) {
			return "none";
		}
		return metadata.slidingWindow && metadata.slidingWindowLayers?.[layer] ? "swa" : "full";
	});
}

/** Options of the memory estimate, from the launch arguments. */
export interface GgufMemoryOptions {
	/** Effective `--ubatch-size`. Defaults to `LLAMA_DEFAULT_UBATCH` (512). */
	readonly ubatchTokens?: number;
	/** `--parallel` sequences (separate KV/recurrent streams). Defaults to 1. */
	readonly parallel?: number;
	/** Bytes per K/V element: 2 for the default f16 cache. */
	readonly bytesPerElement?: number;
}

/** The context-dependent and fixed buffers of a served model, besides its weights. */
export interface GgufMemoryEstimate {
	/** Full-attention KV cache: grows with the context. */
	readonly kvBytes: number;
	/** Sliding-window KV cache: `min(ctx / parallel, window + ubatch)` cells per sequence, padded to 256. */
	readonly swaBytes: number;
	/** Recurrent state (f32), fixed per sequence. */
	readonly recurrentBytes: number;
	/** Compute buffers: the logits of one ubatch plus activations. */
	readonly computeBytes: number;
}

export function hasRecurrentLayers(metadata: GgufModelMetadata): boolean {
	return layerKinds(metadata).includes("recurrent");
}

/**
 * Estimates the memory llama.cpp allocates besides weights for `ctxTokens` of total context
 * (`--ctx-size` is the shared pool split across `--parallel` slots):
 * - full-attention layers: `pad256(ctx)` cells;
 * - SWA layers: `pad256(min(ceil(ctx / parallel), window + ubatch))` cells per sequence;
 * - recurrent layers: `(conv_kernel - 1) * (inner + 2 * groups * state) + state * inner` f32 values per sequence;
 * - compute: f32 logits of one ubatch (`vocab * ubatch`) plus 8 activation rows of `embedding_length` per ubatch token.
 */
export function estimateContextMemory(
	metadata: GgufModelMetadata,
	ctxTokens: number,
	options: GgufMemoryOptions = {},
): GgufMemoryEstimate {
	const bytesPerElement = options.bytesPerElement ?? 2;
	const ubatch = Math.max(1, options.ubatchTokens ?? LLAMA_DEFAULT_UBATCH);
	const streams = Math.max(1, options.parallel ?? 1);
	const heads = headsPerLayer(metadata);
	const kinds = layerKinds(metadata);
	const fullCells = padCells(ctxTokens);
	const swaCells = metadata.slidingWindow
		? padCells(Math.min(Math.ceil(ctxTokens / streams), metadata.slidingWindow + ubatch)) * streams
		: 0;
	const ssm = metadata.ssm;
	const recurrentValues = ssm
		? (ssm.convKernel - 1) * (ssm.innerSize + 2 * ssm.groupCount * ssm.stateSize) +
			ssm.stateSize * ssm.innerSize
		: 0;
	let kvBytes = 0;
	let swaBytes = 0;
	let recurrentBytes = 0;
	kinds.forEach((kind, layer) => {
		const layerHeads = heads[layer] ?? 0;
		switch (kind) {
			case "full":
				kvBytes +=
					layerHeads * (metadata.keyLength + metadata.valueLength) * bytesPerElement * fullCells;
				break;
			case "swa":
				swaBytes +=
					layerHeads *
					((metadata.keyLengthSwa ?? metadata.keyLength) +
						(metadata.valueLengthSwa ?? metadata.valueLength)) *
					bytesPerElement *
					swaCells;
				break;
			case "recurrent":
				recurrentBytes += recurrentValues * F32_BYTES * streams;
				break;
		}
	});
	const computeBytes =
		((metadata.vocabSize ?? DEFAULT_VOCAB_SIZE) +
			COMPUTE_ACTIVATION_ROWS * metadata.embeddingLength) *
		ubatch *
		F32_BYTES;
	return { kvBytes, swaBytes, recurrentBytes, computeBytes };
}

/** Sum of all buffers in `estimateContextMemory`, in bytes. */
export function estimateContextMemoryBytes(
	metadata: GgufModelMetadata,
	ctxTokens: number,
	options: GgufMemoryOptions = {},
): number {
	const estimate = estimateContextMemory(metadata, ctxTokens, options);
	return estimate.kvBytes + estimate.swaBytes + estimate.recurrentBytes + estimate.computeBytes;
}

/** Opens `filePath` as a `GgufByteSource`; the caller closes it. */
export async function openGgufFile(
	filePath: string,
): Promise<GgufByteSource & { close(): Promise<void> }> {
	const handle = await open(filePath, "r");
	try {
		const { size } = await handle.stat();
		return {
			size,
			read: async (offset, length) => {
				const buffer = new Uint8Array(length);
				const { bytesRead } = await handle.read(buffer, 0, length, offset);
				return buffer.subarray(0, bytesRead);
			},
			close: () => handle.close(),
		};
	} catch (error) {
		await handle.close();
		throw error;
	}
}

/** Reads KV-cache-relevant metadata from a local GGUF file. */
export async function readGgufModelMetadataFromFile(filePath: string): Promise<GgufModelMetadata> {
	const source = await openGgufFile(filePath);
	try {
		return await readGgufModelMetadata(source);
	} finally {
		await source.close();
	}
}
