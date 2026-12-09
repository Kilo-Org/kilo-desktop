import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { create as createTar } from "tar";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	PAGES_STAGE_MANIFEST,
	stagePagesServer,
	validateStagedPagesServer,
} from "./stage-pages-server.js";

const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string) {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function buildFakePagesTarball(options: { readonly omitOutput?: boolean } = {}) {
	const source = await tempDir("pages-pkg-src-");
	await mkdir(path.join(source, "worker"));
	await mkdir(path.join(source, "output"));
	await mkdir(path.join(source, "public"));
	await writeFile(path.join(source, "build-receipt.json"), JSON.stringify({ build_id: "abc123" }));
	await writeFile(path.join(source, "wrangler.json"), JSON.stringify({ main: "worker/index.js" }));
	await writeFile(path.join(source, "worker", "index.js"), "export default {}");
	if (!options.omitOutput) {
		await writeFile(path.join(source, "output", "worker.js"), "export default { fetch() {} }");
	}
	await writeFile(path.join(source, "public", "app.js"), "console.log('pages')");

	const outDir = await tempDir("pages-pkg-tar-");
	const archivePath = path.join(outDir, "pages-package-abc123.tar.gz");
	await createTar({ gzip: true, cwd: source, file: archivePath }, [
		"build-receipt.json",
		"wrangler.json",
		"worker",
		"output",
		"public",
	]);
	const archive = await readFile(archivePath);
	return {
		archive,
		release: {
			tag: "pages-abc123",
			buildId: "abc123",
			commit: "a".repeat(40),
			repository: "https://github.com/nteract/nteract.git",
		},
		artifact: {
			assetName: "pages-package-abc123.tar.gz",
			bytes: archive.byteLength,
			sha256: sha256(archive),
		},
	};
}

describe("stagePagesServer", () => {
	it("downloads, verifies, extracts, writes staged.json, and skips re-download when current", async () => {
		const root = await tempDir("pages-stage-dst-");
		const destinationDirectory = path.join(root, "pages-server");
		const { archive, release, artifact } = await buildFakePagesTarball();
		const fetchMock = vi.fn(async () => new Response(new Uint8Array(archive), { status: 200 }));

		const first = await stagePagesServer({
			destinationDirectory,
			release,
			artifact,
			fetch: fetchMock as unknown as typeof fetch,
		});
		expect(first).toEqual({ staged: true, destinationDirectory });
		expect(fetchMock).toHaveBeenCalledTimes(1);

		const manifest = await validateStagedPagesServer(
			destinationDirectory,
			release,
			artifact.sha256,
		);
		expect(manifest.buildId).toBe("abc123");
		expect(manifest.files.map((entry) => entry.path)).toContain("worker/index.js");
		expect(manifest.files.map((entry) => entry.path)).toContain("output/worker.js");

		const second = await stagePagesServer({
			destinationDirectory,
			release,
			artifact,
			fetch: fetchMock as unknown as typeof fetch,
		});
		expect(second).toEqual({ staged: false, destinationDirectory });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("re-stages when a staged file is tampered with and rejects bad archive checksums", async () => {
		const root = await tempDir("pages-stage-tamper-");
		const destinationDirectory = path.join(root, "pages-server");
		const { archive, release, artifact } = await buildFakePagesTarball();
		const fetchMock = vi.fn(async () => new Response(new Uint8Array(archive), { status: 200 }));

		await stagePagesServer({
			destinationDirectory,
			release,
			artifact,
			fetch: fetchMock as unknown as typeof fetch,
		});
		await writeFile(path.join(destinationDirectory, "worker", "index.js"), "tampered");

		const healed = await stagePagesServer({
			destinationDirectory,
			release,
			artifact,
			fetch: fetchMock as unknown as typeof fetch,
		});
		expect(healed.staged).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(await readFile(path.join(destinationDirectory, PAGES_STAGE_MANIFEST), "utf8")).toContain(
			`"buildId": "abc123"`,
		);

		await expect(
			stagePagesServer({
				destinationDirectory: path.join(root, "bad"),
				release,
				artifact: { ...artifact, sha256: "0".repeat(64) },
				fetch: (async () => new Response(new Uint8Array(archive), { status: 200 })) as typeof fetch,
			}),
		).rejects.toThrow(/SHA-256 mismatch/);
	});

	it("rejects an archive missing required bundle files", async () => {
		const root = await tempDir("pages-stage-incomplete-");
		const { archive, release, artifact } = await buildFakePagesTarball({ omitOutput: true });

		await expect(
			stagePagesServer({
				destinationDirectory: path.join(root, "pages-server"),
				release,
				artifact,
				fetch: (async () => new Response(new Uint8Array(archive), { status: 200 })) as typeof fetch,
			}),
		).rejects.toThrow(/missing output\/worker\.js/);
	});
});
