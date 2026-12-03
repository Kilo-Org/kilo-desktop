import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, it, onTestFinished } from "vitest";

import { fetchReleaseArtifact } from "./fetch-release-artifact.js";

const archive = Buffer.from(
	"UEsDBBQAAAAAAAAAIQCVeqDVIgAAACIAAAAQAAAAbWFrZS91cGRhdGVyLnppcHN5bnRoZXRpYyBzaWduZWQgaW5zdGFsbGVyIHBheWxvYWRQSwECFAMUAAAAAAAAACEAlXqg1SIAAAAiAAAAEAAAAAAAAAAAAAAAgAEAAAAAbWFrZS91cGRhdGVyLnppcFBLBQYAAAAAAQABAD4AAABQAAAAAAA=",
	"base64",
);
const pin = `123:sha256:${createHash("sha256").update(archive).digest("hex")}`;
const credentials = { repository: "test/desktop", token: "synthetic-read-token" };
const api = "https://api.github.com/repos/test/desktop/actions/artifacts/123/zip";
const blob = "https://artifact.example.invalid/download";

async function outputDirectory(): Promise<string> {
	const root = await mkdtemp(path.join(os.tmpdir(), "release-pin-fixture-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	return path.join(root, "extracted");
}

function responses(body: BodyInit): typeof fetch {
	return async (url, options) => {
		if (String(url) === api) {
			expect(new Headers(options?.headers).get("authorization")).toBe(
				`Bearer ${credentials.token}`,
			);
			expect(options?.redirect).toBe("manual");
			return new Response(null, { status: 302, headers: { location: blob } });
		}
		expect(String(url)).toBe(blob);
		expect(new Headers(options?.headers).has("authorization")).toBe(false);
		return new Response(body);
	};
}

it("extracts the exact pinned archive without forwarding the GitHub token", async () => {
	const destination = await outputDirectory();
	await fetchReleaseArtifact(pin, destination, credentials, responses(archive));
	expect(await readFile(path.join(destination, "make", "updater.zip"), "utf8")).toBe(
		"synthetic signed installer payload",
	);
});

it("rejects replacement bytes before extracting anything", async () => {
	const destination = await outputDirectory();
	await expect(
		fetchReleaseArtifact(pin, destination, credentials, responses("replacement")),
	).rejects.toThrow("SHA-256 mismatch for release artifact 123");
	await expect(stat(destination)).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not find a same-name replacement when the original ID is gone", async () => {
	const destination = await outputDirectory();
	const requests: string[] = [];
	await expect(
		fetchReleaseArtifact(pin, destination, credentials, async (url) => {
			requests.push(String(url));
			return new Response(null, { status: 404 });
		}),
	).rejects.toThrow("release artifact 123 (HTTP 404)");
	expect(requests).toEqual([api]);
	await expect(stat(destination)).rejects.toMatchObject({ code: "ENOENT" });
});
