/** Pinned nteract Pages release package used for packaged desktop builds. */
export const PAGES_RELEASE = {
	tag: "pages-652cb90016de",
	buildId: "652cb90016de",
	commit: "1c2a554a81076d8a0e3d42ca6726ac224ad350da",
	repository: "https://github.com/nteract/nteract.git",
} as const;

export interface PagesServerArchive {
	readonly assetName: string;
	readonly bytes: number;
	readonly sha256: string;
}

/** Platform-independent Pages Worker + browser + output Worker release tarball. */
export const PAGES_SERVER_ARCHIVE = {
	assetName: "pages-package-652cb90016de.tar.gz",
	bytes: 14_446_205,
	sha256: "23437e96576006c50897fe47f3443c6f9fdb5c912363ea286859cd695891c5ff",
} as const satisfies PagesServerArchive;

/** Pinned celld runtime release (Apache-2.0) used to run the Pages Worker locally. */
export const CELLD_RELEASE = {
	tag: "v0.6.3",
	version: "0.6.3",
	repository: "https://github.com/denoland/celld.git",
} as const;

export interface CelldArtifact {
	readonly target: string;
	readonly platform: NodeJS.Platform;
	readonly arch: NodeJS.Architecture;
	readonly assetName: string;
	readonly executable: string;
	/** Compressed `.gz` release asset size and digest verified on download. */
	readonly bytes: number;
	readonly sha256: string;
}

/**
 * `celld` release assets published by `denoland/celld` for supported desktop
 * targets (`darwin-arm64`, `linux-x64`, `linux-arm64`). Platforms without a
 * published binary (`darwin-x64`, `win32-*`) skip staging and report Pages as
 * unavailable at runtime.
 */
export const CELLD_ARTIFACTS = [
	{
		target: "darwin-arm64",
		platform: "darwin",
		arch: "arm64",
		assetName: "celld-aarch64-apple-darwin.gz",
		executable: "celld",
		bytes: 22_082_073,
		sha256: "2df6b08369345db8c1f9a5edcf3932cecaa6fb35f4658575a6db17df28c22371",
	},
	{
		target: "linux-x64",
		platform: "linux",
		arch: "x64",
		assetName: "celld-x86_64-unknown-linux-gnu.gz",
		executable: "celld",
		bytes: 25_157_496,
		sha256: "5084a083472cf036551a7eac63fa24d22bb9a56323c517f63205724c12783047",
	},
	{
		target: "linux-arm64",
		platform: "linux",
		arch: "arm64",
		assetName: "celld-aarch64-unknown-linux-gnu.gz",
		executable: "celld",
		bytes: 24_244_285,
		sha256: "6d617cdf9f049e43ca6a4e37c4cce5d8e35395c8e86b371c984d32ba7d803bf5",
	},
] as const satisfies readonly CelldArtifact[];

export function getCelldArtifact(
	platform: NodeJS.Platform = process.platform,
	arch: NodeJS.Architecture = process.arch,
): CelldArtifact | undefined {
	return CELLD_ARTIFACTS.find(
		(artifact) => artifact.platform === platform && artifact.arch === arch,
	);
}

export function celldDownloadUrl(artifact: CelldArtifact): string {
	const repositoryUrl = CELLD_RELEASE.repository.replace(/\.git$/, "");
	return `${repositoryUrl}/releases/download/${CELLD_RELEASE.tag}/${artifact.assetName}`;
}

export function pagesServerDownloadUrl(
	release: { readonly repository: string; readonly tag: string } = PAGES_RELEASE,
	artifact: Pick<PagesServerArchive, "assetName"> = PAGES_SERVER_ARCHIVE,
): string {
	const repositoryUrl = release.repository.replace(/\.git$/, "");
	return `${repositoryUrl}/releases/download/${release.tag}/${artifact.assetName}`;
}
