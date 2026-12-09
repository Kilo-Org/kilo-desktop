import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { CelldArtifact } from "../artifacts.js";
import { CELLD_STAGE_MANIFEST, stageCelld } from "./stage-celld.js";

const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir() {
	const dir = await mkdtemp(path.join(os.tmpdir(), "pages-stage-celld-"));
	dirs.push(dir);
	return dir;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function fakeArtifact(
	platform: "darwin" | "linux",
	arch: "arm64" | "x64",
	binary: Buffer,
): { archive: Buffer; artifact: CelldArtifact } {
	const archive = gzipSync(binary);
	return {
		archive,
		artifact: {
			target: `${platform}-${arch}`,
			platform,
			arch,
			assetName: `celld-${platform}-${arch}.gz`,
			executable: "celld",
			bytes: archive.byteLength,
			sha256: sha256(archive),
		},
	};
}

describe("stageCelld", () => {
	it("downloads, verifies, decompresses, and caches the pinned binary", async () => {
		const root = await tempDir();
		// Mach-O 64-bit little-endian magic (`0xcffaedfe` big-endian) + payload.
		const binary = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from("celld-bin")]);
		const { archive, artifact } = fakeArtifact("darwin", "arm64", binary);
		const fetchMock = vi.fn(async () => new Response(new Uint8Array(archive), { status: 200 }));

		const first = await stageCelld({
			resourceRoot: root,
			artifact,
			fetch: fetchMock as unknown as typeof fetch,
		});
		expect(first).toMatchObject({ skipped: false, staged: true });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		if (!first.skipped) {
			expect(await readFile(first.executablePath)).toEqual(binary);
			const info = await stat(first.executablePath);
			expect(info.mode & 0o111).not.toBe(0);
			const manifest = JSON.parse(
				await readFile(path.join(first.targetDirectory, CELLD_STAGE_MANIFEST), "utf8"),
			) as { sha256: string; bytes: number };
			expect(manifest.bytes).toBe(binary.byteLength);
			expect(manifest.sha256).toBe(sha256(binary));
		}

		const second = await stageCelld({
			resourceRoot: root,
			artifact,
			fetch: fetchMock as unknown as typeof fetch,
		});
		expect(second).toMatchObject({ skipped: false, staged: false });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("skips unsupported platforms cleanly without fetching", async () => {
		const root = await tempDir();
		const fetchMock = vi.fn();

		const result = await stageCelld({
			resourceRoot: root,
			platform: "win32",
			arch: "x64",
			fetch: fetchMock as unknown as typeof fetch,
		});

		expect(result).toEqual({ skipped: true, staged: false, target: "win32-x64" });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects digest mismatches and non-native decompressed payloads", async () => {
		const root = await tempDir();
		const elfBinary = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("elf")]);
		const { archive, artifact } = fakeArtifact("linux", "x64", elfBinary);

		await expect(
			stageCelld({
				resourceRoot: root,
				artifact: { ...artifact, sha256: "0".repeat(64) },
				fetch: (async () => new Response(new Uint8Array(archive), { status: 200 })) as typeof fetch,
			}),
		).rejects.toThrow(/SHA-256 mismatch/);

		const badBinary = Buffer.from("not-an-executable-header");
		const bad = fakeArtifact("linux", "x64", badBinary);
		await expect(
			stageCelld({
				resourceRoot: root,
				artifact: bad.artifact,
				fetch: (async () =>
					new Response(new Uint8Array(bad.archive), { status: 200 })) as typeof fetch,
			}),
		).rejects.toThrow(/not a valid linux executable/);
	});

	it("retries transient 5xx download failures, fails fast on 404, rejects size mismatch, and supports local archive overrides", async () => {
		const root = await tempDir();
		const elfBinary = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("elf")]);
		const { archive, artifact } = fakeArtifact("linux", "x64", elfBinary);

		const retryingFetch = vi
			.fn()
			.mockResolvedValueOnce(new Response("busy", { status: 503 }))
			.mockResolvedValueOnce(new Response(new Uint8Array(archive), { status: 200 }));
		const retried = await stageCelld({
			resourceRoot: path.join(root, "retry"),
			artifact,
			retryDelayMs: 1,
			fetch: retryingFetch as unknown as typeof fetch,
		});
		expect(retried).toMatchObject({ skipped: false, staged: true });
		expect(retryingFetch).toHaveBeenCalledTimes(2);

		const notFoundFetch = vi.fn(async () => new Response("missing", { status: 404 }));
		await expect(
			stageCelld({
				resourceRoot: path.join(root, "missing"),
				artifact,
				retryDelayMs: 1,
				fetch: notFoundFetch as unknown as typeof fetch,
			}),
		).rejects.toThrow(/HTTP 404/);
		expect(notFoundFetch).toHaveBeenCalledTimes(1);

		await expect(
			stageCelld({
				resourceRoot: path.join(root, "size"),
				artifact: { ...artifact, bytes: artifact.bytes + 1 },
				fetch: (async () => new Response(new Uint8Array(archive), { status: 200 })) as typeof fetch,
			}),
		).rejects.toThrow(/size mismatch/);

		const localArchive = path.join(root, "local.gz");
		await writeFile(localArchive, archive);
		const fromLocal = await stageCelld({
			resourceRoot: path.join(root, "local"),
			artifact,
			sourceArchivePath: localArchive,
		});
		expect(fromLocal).toMatchObject({ skipped: false, staged: true });
	});
});
