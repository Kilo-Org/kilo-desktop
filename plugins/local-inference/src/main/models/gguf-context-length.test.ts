import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	cachedGgufContextLength,
	ggufContextLength,
	readGgufContextLength,
} from "./gguf-context-length";

const u32 = (value: number) => {
	const buffer = Buffer.alloc(4);
	buffer.writeUInt32LE(value);
	return buffer;
};
const u64 = (value: number) => {
	const buffer = Buffer.alloc(8);
	buffer.writeBigUInt64LE(BigInt(value));
	return buffer;
};
const str = (value: string) => Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);

type Entry = readonly [key: string, value: Buffer];
const stringValue = (value: string) => Buffer.concat([u32(8), str(value)]);
const u32Value = (value: number) => Buffer.concat([u32(4), u32(value)]);
const stringArray = (values: readonly string[]) =>
	Buffer.concat([u32(9), u32(8), u64(values.length), ...values.map(str)]);
const f32Array = (count: number) =>
	Buffer.concat([u32(9), u32(6), u64(count), Buffer.alloc(count * 4)]);

function gguf(entries: readonly Entry[], version = 3): Buffer {
	return Buffer.concat([
		Buffer.from("GGUF"),
		u32(version),
		u64(0),
		u64(entries.length),
		...entries.map(([key, value]) => Buffer.concat([str(key), value])),
	]);
}

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), "gguf-ctx-"));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

async function file(bytes: Buffer): Promise<string> {
	const target = path.join(dir, `${String(Math.random()).slice(2)}.gguf`);
	await writeFile(target, bytes);
	return target;
}

describe("ggufContextLength", () => {
	it("reads the architecture's context_length past other keys and arrays", async () => {
		const model = await file(
			gguf([
				["general.architecture", stringValue("qwen3")],
				["general.tags", stringArray(["a", "bc"])],
				["qwen3.rope.freq", f32Array(3)],
				["qwen3.context_length", u32Value(40_960)],
				["tokenizer.ggml.tokens", stringArray(["x"])],
			]),
		);

		await expect(ggufContextLength(model)).resolves.toBe(40_960);
	});

	it("says nothing for files that aren't GGUF v2+ or don't name a context", async () => {
		await expect(ggufContextLength(await file(Buffer.from("GGUF")))).resolves.toBeUndefined();
		await expect(
			ggufContextLength(await file(gguf([["qwen3.context_length", u32Value(8)]], 1))),
		).resolves.toBeUndefined();
		await expect(
			ggufContextLength(await file(gguf([["qwen3.context_length", stringValue("8")]]))),
		).resolves.toBeUndefined();
		await expect(
			ggufContextLength(await file(gguf([["general.name", stringValue("x")]]))),
		).resolves.toBeUndefined();
		await expect(ggufContextLength(path.join(dir, "missing.gguf"))).resolves.toBeUndefined();
	});

	it("takes the named architecture's key over another model's", async () => {
		const model = await file(
			gguf([
				["general.architecture", stringValue("qwen3")],
				["clip.context_length", u32Value(2_048)],
				["clip.vision.context_length", u32Value(1_024)],
				["qwen3.context_length", u32Value(40_960)],
			]),
		);

		await expect(ggufContextLength(model)).resolves.toBe(40_960);
	});

	it("takes a context written before the architecture once the architecture names it", async () => {
		const model = await file(
			gguf([
				["clip.context_length", u32Value(2_048)],
				["llama.context_length", u32Value(8_192)],
				["general.architecture", stringValue("llama")],
			]),
		);

		await expect(ggufContextLength(model)).resolves.toBe(8_192);
	});

	it("rejects a file with more pre-architecture contexts than any model has", async () => {
		const decoys = Array.from({ length: 1_000 }, (_, index): Entry => [
			`decoy${String(index)}.context_length`,
			u32Value(1),
		]);
		const model = await file(
			gguf([
				...decoys,
				["llama.context_length", u32Value(8_192)],
				["general.architecture", stringValue("llama")],
			]),
		);

		await expect(readGgufContextLength(model)).resolves.toEqual({
			contextLength: undefined,
			settled: true,
		});
	});

	it("reads uint64 contexts", async () => {
		const model = await file(
			gguf([
				["general.architecture", stringValue("llama")],
				["llama.context_length", Buffer.concat([u32(10), u64(131_072)])],
			]),
		);

		await expect(ggufContextLength(model)).resolves.toBe(131_072);
	});

	it("reads across chunk boundaries and past large skipped arrays", async () => {
		const model = await file(
			gguf([
				["general.architecture", stringValue("llama")],
				["llama.rope.freq", f32Array(300_000)],
				["general.padding", stringValue("p".repeat(1_048_000))],
				["tokenizer.ggml.tokens", stringArray(Array.from({ length: 50_000 }, (_, i) => `t${i}`))],
				["llama.context_length", u32Value(32_768)],
			]),
		);

		await expect(ggufContextLength(model)).resolves.toBe(32_768);
	});

	it("rejects truncated files, nested arrays and impossible counts", async () => {
		const whole = gguf([
			["general.architecture", stringValue("llama")],
			["llama.context_length", u32Value(8_192)],
		]);
		const nested = Buffer.concat([u32(9), u32(9), u64(1), u32(9), u64(1), u32(4), u64(0)]);
		const hugeStrings = Buffer.concat([u32(9), u32(8), u64(2 ** 40)]);
		const hugeKeys = Buffer.concat([Buffer.from("GGUF"), u32(3), u64(0), u64(2 ** 40)]);

		await expect(
			ggufContextLength(await file(whole.subarray(0, whole.length - 3))),
		).resolves.toBeUndefined();
		await expect(
			ggufContextLength(
				await file(
					gguf([
						["x.nested", nested],
						["llama.context_length", u32Value(8)],
					]),
				),
			),
		).resolves.toBeUndefined();
		await expect(
			ggufContextLength(
				await file(
					gguf([
						["x.strings", hugeStrings],
						["llama.context_length", u32Value(8)],
					]),
				),
			),
		).resolves.toBeUndefined();
		await expect(ggufContextLength(await file(hugeKeys))).resolves.toBeUndefined();
	});
});

describe("cachedGgufContextLength", () => {
	const model = (tokens: number) =>
		gguf([
			["general.architecture", stringValue("llama")],
			["llama.context_length", u32Value(tokens)],
		]);

	it("remembers a file's context until the file changes", async () => {
		const target = await file(model(8_192));
		const mtime = new Date(2026, 0, 1);
		await utimes(target, mtime, mtime);
		const read = cachedGgufContextLength();
		await expect(read(target)).resolves.toBe(8_192);

		// Same size and time: the same file as far as the cache can tell.
		await writeFile(target, model(4_096));
		await utimes(target, mtime, mtime);
		await expect(read(target)).resolves.toBe(8_192);

		const later = new Date(mtime.getTime() + 60_000);
		await utimes(target, later, later);
		await expect(read(target)).resolves.toBe(4_096);
	});

	it("forgets a file's earlier versions once it's replaced", async () => {
		const target = await file(model(8_192));
		const first = new Date(2026, 0, 1);
		const second = new Date(first.getTime() + 60_000);
		await utimes(target, first, first);
		const read = cachedGgufContextLength();
		await expect(read(target)).resolves.toBe(8_192);

		await writeFile(target, model(4_096));
		await utimes(target, second, second);
		await expect(read(target)).resolves.toBe(4_096);

		// The first version's size and time again: read anew, not answered from the old entry.
		await writeFile(target, model(16_384));
		await utimes(target, first, first);
		await expect(read(target)).resolves.toBe(16_384);
	});

	it("reads a file again after it couldn't be read, and says so", async () => {
		const target = path.join(dir, "late.gguf");
		const unreadable = vi.fn();
		const read = cachedGgufContextLength(unreadable);

		await expect(read(target)).resolves.toBeUndefined();
		expect(unreadable).toHaveBeenCalledWith(target);

		await writeFile(target, model(16_384));
		await expect(read(target)).resolves.toBe(16_384);
	});
});
