/**
 * Reads the context a GGUF model was trained with (`<arch>.context_length`,
 * where `<arch>` is its `general.architecture`) from its metadata, as an
 * upper bound on the context llama-server runs it with when no `ctx-size` is
 * set.
 *
 * Model files are untrusted input read in the main process, so the parser is
 * bounded: it scans at most `MAX_SCAN_BYTES`, rejects counts the remaining
 * bytes couldn't hold, rejects arrays of arrays (llama.cpp doesn't accept
 * them either), caps key and architecture string lengths, and caps the
 * contexts it keeps while the architecture is still unknown. Converters
 * write `general.*` and then the architecture's keys before the tokenizer
 * arrays, so the read usually stops within the first chunk; when they don't,
 * the scan still finds the key within the cap.
 */
import { open, stat, type FileHandle } from "node:fs/promises";

/** Larger than any real metadata section, far smaller than the tensor data after it. */
const MAX_SCAN_BYTES = 64 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const GGUF_MAGIC = "GGUF";
/** v1 used 32-bit counts; v2 and v3 use the 64-bit layout read here. */
const MIN_GGUF_VERSION = 2;
/** GGUF limits keys to 65,535 bytes. */
const MAX_KEY_BYTES = 65_535;
const MAX_ARCHITECTURE_BYTES = 256;
/** Real files carry one or two (a projector's beside the model's); more is malformed. */
const MAX_EARLY_CONTEXTS = 16;
/** Smallest key/value pair: an empty key's 8-byte length, a 4-byte type, and a 1-byte value. */
const MIN_PAIR_BYTES = 13;
/** Smallest array element that isn't fixed-size: an empty string's 8-byte length. */
const MIN_STRING_BYTES = 8;

const ValueType = {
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
type ValueType = (typeof ValueType)[keyof typeof ValueType];

const FIXED_SIZES: Partial<Record<ValueType, number>> = {
	[ValueType.Uint8]: 1,
	[ValueType.Int8]: 1,
	[ValueType.Bool]: 1,
	[ValueType.Uint16]: 2,
	[ValueType.Int16]: 2,
	[ValueType.Uint32]: 4,
	[ValueType.Int32]: 4,
	[ValueType.Float32]: 4,
	[ValueType.Uint64]: 8,
	[ValueType.Int64]: 8,
	[ValueType.Float64]: 8,
};

/** The file is not a GGUF this parser accepts; the answer is final for this file. */
class Malformed extends Error {}

/** Sequential little-endian reads over a file, a chunk at a time, within `limit` bytes. */
class Reader {
	readonly #file: FileHandle;
	readonly #limit: number;
	#buffer = Buffer.alloc(0);
	#bufferStart = 0;
	#position = 0;

	constructor(file: FileHandle, size: number) {
		this.#file = file;
		this.#limit = Math.min(size, MAX_SCAN_BYTES);
	}

	/** Bytes left before the scan limit (or the end of the file). */
	get remaining(): number {
		return this.#limit - this.#position;
	}

	async #ensure(bytes: number): Promise<void> {
		if (bytes > this.remaining) throw new Malformed();
		const end = this.#position + bytes;
		if (this.#position >= this.#bufferStart && end <= this.#bufferStart + this.#buffer.length) {
			return;
		}
		const length = Math.min(Math.max(bytes, CHUNK_BYTES), this.remaining);
		const chunk = Buffer.alloc(length);
		const { bytesRead } = await this.#file.read(chunk, 0, length, this.#position);
		if (bytesRead < bytes) throw new Malformed();
		this.#buffer = chunk.subarray(0, bytesRead);
		this.#bufferStart = this.#position;
	}

	async bytes(count: number): Promise<Buffer> {
		await this.#ensure(count);
		const offset = this.#position - this.#bufferStart;
		this.#position += count;
		return this.#buffer.subarray(offset, offset + count);
	}

	skip(count: number): void {
		if (count > this.remaining) throw new Malformed();
		this.#position += count;
	}

	async u32(): Promise<number> {
		return (await this.bytes(4)).readUInt32LE(0);
	}

	async u64(): Promise<number> {
		const value = (await this.bytes(8)).readBigUInt64LE(0);
		if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Malformed();
		return Number(value);
	}

	/** A string of at most `maxBytes`; longer ones are skipped and answer undefined. */
	async string(maxBytes: number): Promise<string | undefined> {
		const length = await this.u64();
		if (length > maxBytes) {
			this.skip(length);
			return undefined;
		}
		return (await this.bytes(length)).toString("utf8");
	}
}

async function readInteger(reader: Reader, type: ValueType): Promise<number | undefined> {
	const size = FIXED_SIZES[type];
	if (size === undefined) throw new Malformed();
	const bytes = await reader.bytes(size);
	switch (type) {
		case ValueType.Uint8:
			return bytes.readUInt8(0);
		case ValueType.Int8:
			return bytes.readInt8(0);
		case ValueType.Uint16:
			return bytes.readUInt16LE(0);
		case ValueType.Int16:
			return bytes.readInt16LE(0);
		case ValueType.Uint32:
			return bytes.readUInt32LE(0);
		case ValueType.Int32:
			return bytes.readInt32LE(0);
		case ValueType.Uint64: {
			const value = bytes.readBigUInt64LE(0);
			return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined;
		}
		case ValueType.Int64: {
			const value = bytes.readBigInt64LE(0);
			return value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined;
		}
		default:
			return undefined;
	}
}

async function skipValue(reader: Reader, type: ValueType): Promise<void> {
	const size = FIXED_SIZES[type];
	if (size !== undefined) return reader.skip(size);
	if (type === ValueType.String) return reader.skip(await reader.u64());
	if (type !== ValueType.Array) throw new Malformed();
	const elementType = (await reader.u32()) as ValueType;
	const count = await reader.u64();
	const elementSize = FIXED_SIZES[elementType];
	if (elementSize !== undefined) return reader.skip(elementSize * count);
	if (elementType !== ValueType.String) throw new Malformed();
	if (count > reader.remaining / MIN_STRING_BYTES) throw new Malformed();
	for (let index = 0; index < count; index += 1) {
		// Sequential by nature: each string's length says where the next one starts.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		reader.skip(await reader.u64());
	}
}

/**
 * What the file says, once parsed: `settled` when the answer holds for this
 * file as it is (a context, or none to find); unsettled when it couldn't be
 * read, so a later read may do better.
 */
export interface GgufContextRead {
	readonly contextLength: number | undefined;
	readonly settled: boolean;
}

async function parse(file: FileHandle, size: number): Promise<number | undefined> {
	const reader = new Reader(file, size);
	if ((await reader.bytes(4)).toString("ascii") !== GGUF_MAGIC) return undefined;
	if ((await reader.u32()) < MIN_GGUF_VERSION) return undefined;
	await reader.u64(); // tensor count
	const keyCount = await reader.u64();
	if (keyCount > reader.remaining / MIN_PAIR_BYTES) throw new Malformed();
	let architecture: string | undefined;
	// A `<name>.context_length` met before `general.architecture` names the model's arch.
	const early = new Map<string, number | undefined>();
	for (let index = 0; index < keyCount; index += 1) {
		const key = await reader.string(MAX_KEY_BYTES);
		const type = (await reader.u32()) as ValueType;
		if (key === "general.architecture" && type === ValueType.String) {
			architecture = await reader.string(MAX_ARCHITECTURE_BYTES);
			if (architecture !== undefined && early.has(architecture)) return early.get(architecture);
			continue;
		}
		const prefix = key?.endsWith(".context_length") ? key.slice(0, -".context_length".length) : "";
		if (prefix && !prefix.includes(".")) {
			if (architecture === prefix) return positive(await readInteger(reader, type));
			if (architecture === undefined && Buffer.byteLength(prefix) <= MAX_ARCHITECTURE_BYTES) {
				if (!early.has(prefix) && early.size >= MAX_EARLY_CONTEXTS) throw new Malformed();
				early.set(prefix, positive(await readInteger(reader, type)));
				continue;
			}
		}
		await skipValue(reader, type);
	}
	return architecture === undefined && early.size === 1 ? [...early.values()][0] : undefined;
}

const positive = (value: number | undefined) => (value && value > 0 ? value : undefined);

/** The training context of the GGUF at `path`, in tokens (see `GgufContextRead`). */
export async function readGgufContextLength(path: string): Promise<GgufContextRead> {
	let file: FileHandle | undefined;
	try {
		file = await open(path, "r");
		const { size } = await file.stat();
		return { contextLength: await parse(file, size), settled: true };
	} catch (error) {
		return { contextLength: undefined, settled: error instanceof Malformed };
	} finally {
		await file?.close().catch(() => undefined);
	}
}

/** The training context of the GGUF at `path`, in tokens; undefined when it can't be told. */
export async function ggufContextLength(path: string): Promise<number | undefined> {
	return (await readGgufContextLength(path)).contextLength;
}

/**
 * `ggufContextLength`, remembered for each path's latest file version (size
 * and modification time) so a replaced file is read again and its earlier
 * versions are forgotten. A read that failed (a locked file, one still
 * downloading, a mount not up) isn't remembered, so the next request tries again.
 */
export function cachedGgufContextLength(
	onUnreadable?: (path: string) => void,
): (path: string) => Promise<number | undefined> {
	const known = new Map<string, { version: string; contextLength: number | undefined }>();
	const inFlight = new Map<string, Promise<number | undefined>>();
	return async (path) => {
		const version = await stat(path)
			.then((info) => `${path}\0${String(info.size)}\0${String(info.mtimeMs)}`)
			.catch(() => undefined);
		if (version === undefined) {
			onUnreadable?.(path);
			return undefined;
		}
		const entry = known.get(path);
		if (entry?.version === version) return entry.contextLength;
		let read = inFlight.get(version);
		if (!read) {
			read = readGgufContextLength(path).then(({ contextLength, settled }) => {
				inFlight.delete(version);
				if (settled) known.set(path, { version, contextLength });
				else onUnreadable?.(path);
				return contextLength;
			});
			inFlight.set(version, read);
		}
		return read;
	};
}
