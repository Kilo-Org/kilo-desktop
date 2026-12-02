import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const targets = {
	mac: ["darwin", "arm64"],
	windows: ["win32", "x64"],
	"windows-arm64": ["win32", "arm64"],
	linux: ["linux", "x64"],
	"linux-arm64": ["linux", "arm64"],
} as const;

const makeResults = z
	.array(
		z.object({
			platform: z.string(),
			arch: z.string(),
			packageJSON: z.object({ name: z.string().min(1), version: z.string() }),
			artifacts: z.array(z.string()).min(1),
		}),
	)
	.min(1);

export async function stageStableRelease(input: {
	artifactRoot: string;
	manifestRoot: string;
	projectRoot: string;
	version: string;
}): Promise<void> {
	const artifactRoot = await realpath(input.artifactRoot);
	const manifestRoot = await realpath(input.manifestRoot);
	const results: z.infer<typeof makeResults> = [];
	for (const [target, [platform, arch]] of Object.entries(targets)) {
		const sourceRoot = path.join(artifactRoot, `release-${target}`);
		const manifestDirectory = path.join(manifestRoot, `forge-make-${target}`);
		const manifests = (await readdir(manifestDirectory)).filter((entry) =>
			/^[a-f0-9]{64}\.forge-make\.json$/.test(entry),
		);
		const [manifest] = manifests;
		if (!manifest || manifests.length !== 1) {
			throw new Error(`Expected one Forge make manifest for ${target}.`);
		}
		const manifestPath = path.join(manifestDirectory, manifest);
		if (!(await lstat(manifestPath)).isFile() || (await realpath(manifestPath)) !== manifestPath) {
			throw new Error(`Expected a downloaded regular Forge manifest for ${target}.`);
		}
		const entries = makeResults.parse(JSON.parse(await readFile(manifestPath, "utf8")));
		for (const entry of entries) {
			if (
				entry.platform !== platform ||
				entry.arch !== arch ||
				entry.packageJSON.version !== input.version
			) {
				throw new Error(`Wrong platform, architecture or version in Forge results for ${target}.`);
			}
			const artifacts = await Promise.all(
				entry.artifacts.map(async (artifact) => {
					const [out, make, ...parts] = artifact.split("/");
					if (
						out !== "out" ||
						make !== "make" ||
						parts.length === 0 ||
						parts.some(
							(part) =>
								!part || part === "." || part === ".." || /[\\:]/.test(part) || part.includes("\0"),
						)
					) {
						throw new Error(`Invalid Forge artifact path for ${target}.`);
					}
					const source = path.join(sourceRoot, ...parts);
					if (!(await lstat(source)).isFile() || (await realpath(source)) !== source) {
						throw new Error(`Expected a downloaded regular artifact for ${target}.`);
					}
					return path.relative(input.projectRoot, source).split(path.sep).join("/");
				}),
			);
			results.push({ ...entry, artifacts });
		}
	}
	const destination = path.join(input.projectRoot, "out", "stable-publish", "make-results");
	await mkdir(destination, { recursive: true });
	await writeFile(path.join(destination, "stable.forge-make.json"), JSON.stringify(results));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { RELEASE_ARTIFACTS_DIR, FORGE_MAKE_RESULTS_DIR, RELEASE_VERSION } = process.env;
	if (!RELEASE_ARTIFACTS_DIR || !FORGE_MAKE_RESULTS_DIR || !RELEASE_VERSION) {
		throw new Error("Stable staging requires the release artifact paths and version.");
	}
	await stageStableRelease({
		artifactRoot: RELEASE_ARTIFACTS_DIR,
		manifestRoot: FORGE_MAKE_RESULTS_DIR,
		projectRoot: path.resolve(import.meta.dirname, ".."),
		version: RELEASE_VERSION,
	});
}
