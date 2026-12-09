import { describe, expect, it } from "vitest";

import {
	CELLD_ARTIFACTS,
	CELLD_RELEASE,
	PAGES_RELEASE,
	PAGES_SERVER_ARCHIVE,
	celldDownloadUrl,
	getCelldArtifact,
	pagesServerDownloadUrl,
} from "./artifacts.js";

describe("pages release artifacts", () => {
	it("pins SHA-256 checksums and sizes for supported celld targets and the Pages archive", () => {
		expect(PAGES_SERVER_ARCHIVE.bytes).toBeGreaterThan(0);
		expect(PAGES_SERVER_ARCHIVE.sha256).toMatch(/^[a-f0-9]{64}$/);
		expect(pagesServerDownloadUrl()).toBe(
			`https://github.com/nteract/nteract/releases/download/${PAGES_RELEASE.tag}/${PAGES_SERVER_ARCHIVE.assetName}`,
		);

		expect(CELLD_ARTIFACTS.map((entry) => entry.target)).toEqual([
			"darwin-arm64",
			"linux-x64",
			"linux-arm64",
		]);
		for (const artifact of CELLD_ARTIFACTS) {
			expect(artifact.bytes).toBeGreaterThan(0);
			expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
			expect(celldDownloadUrl(artifact)).toBe(
				`https://github.com/denoland/celld/releases/download/${CELLD_RELEASE.tag}/${artifact.assetName}`,
			);
		}
	});

	it("returns undefined for unsupported targets instead of throwing", () => {
		expect(getCelldArtifact("darwin", "arm64")?.target).toBe("darwin-arm64");
		expect(getCelldArtifact("linux", "x64")?.target).toBe("linux-x64");
		expect(getCelldArtifact("linux", "arm64")?.target).toBe("linux-arm64");
		expect(getCelldArtifact("darwin", "x64")).toBeUndefined();
		expect(getCelldArtifact("win32", "x64")).toBeUndefined();
		expect(getCelldArtifact("win32", "arm64")).toBeUndefined();
	});
});
