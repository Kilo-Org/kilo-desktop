import { describe, expect, it } from "vitest";

import { packageInstallLinkTelemetry, readPackageInstallLink } from "./package-install-link";

const install = (search: Record<string, string>) =>
	readPackageInstallLink({ packageAction: "install", ...search });

describe("readPackageInstallLink", () => {
	it("is null for a page visit that is not an install link", () => {
		expect(readPackageInstallLink({})).toBeNull();
		expect(readPackageInstallLink({ env: "/opt/conda/envs/dev" })).toBeNull();
	});

	it("reads a package with its source", () => {
		expect(install({ package: "numpy", source: "dot-org" })).toEqual({
			kind: "install",
			packages: [{ name: "numpy", spec: "numpy" }],
			source: "dot-org",
		});
	});

	it("trims the package and pins a version as name=version", () => {
		expect(install({ package: "  numpy ", version: " 1.26.4 " })).toEqual({
			kind: "install",
			packages: [{ name: "numpy", version: "1.26.4", spec: "numpy=1.26.4" }],
		});
		expect(install({ package: "pytorch", version: "1!2.0.0+cpu" })).toMatchObject({
			packages: [{ spec: "pytorch=1!2.0.0+cpu" }],
		});
		expect(install({ package: "numpy", version: "" })).toEqual({
			kind: "install",
			packages: [{ name: "numpy", spec: "numpy" }],
		});
	});

	it("reads anaconda.org's main channel as conda's default channels, not conda's bare main", () => {
		expect(install({ package: "numpy", channel: "main" })).toMatchObject({ channel: "defaults" });
		expect(install({ package: "numpy", channel: "conda-forge" })).toMatchObject({
			channel: "conda-forge",
		});
		expect(install({ package: "numpy", channel: " bioconda/label/dev " })).toMatchObject({
			channel: "bioconda/label/dev",
		});
		expect(install({ package: "numpy", channel: "" })).not.toHaveProperty("channel");
	});

	it("takes a channel named like an Object property as that channel", () => {
		for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) {
			expect(install({ package: "numpy", channel: name })).toMatchObject({
				kind: "install",
				channel: name,
			});
		}
	});

	it("accepts the underscores conda allows in versions", () => {
		expect(install({ package: "openjdk", version: "1.8.0_151" })).toMatchObject({
			kind: "install",
			packages: [{ version: "1.8.0_151", spec: "openjdk=1.8.0_151" }],
		});
	});

	it("reads a comma-separated list of packages, each optionally pinned as name=version", () => {
		expect(
			install({ package: "matplotlib, pandas=2.2.3 ,scipy", channel: "main", source: "dot-org" }),
		).toEqual({
			kind: "install",
			packages: [
				{ name: "matplotlib", spec: "matplotlib" },
				{ name: "pandas", version: "2.2.3", spec: "pandas=2.2.3" },
				{ name: "scipy", spec: "scipy" },
			],
			channel: "defaults",
			source: "dot-org",
		});
		expect(install({ package: "openjdk=1.8.0_151" })).toMatchObject({
			packages: [{ name: "openjdk", version: "1.8.0_151", spec: "openjdk=1.8.0_151" }],
		});
	});

	it("accepts up to 20 packages in one link", () => {
		const names = Array.from({ length: 20 }, (_, index) => `pkg${index}`);
		expect(install({ package: names.join(",") })).toMatchObject({
			kind: "install",
			packages: names.map((name) => ({ name, spec: name })),
		});
		expect(install({ package: [...names, "one-more"].join(",") })).toEqual({
			kind: "invalid",
			reason: "too-many-packages",
		});
	});

	it("rejects the whole list when any entry is invalid or empty", () => {
		for (const bad of [
			"numpy,,pandas",
			"numpy,",
			",numpy",
			"numpy, ",
			"numpy,pandas>=2",
			"numpy,a b",
		]) {
			expect(install({ package: bad })).toEqual({ kind: "invalid", reason: "invalid-package" });
		}
		for (const bad of [
			"numpy,pandas=",
			"numpy,pandas=>=2",
			"numpy,pandas=2.*",
			"numpy,pandas==2.2",
		]) {
			expect(install({ package: bad })).toEqual({ kind: "invalid", reason: "invalid-version" });
		}
	});

	it("rejects a list that names a package twice", () => {
		for (const bad of ["numpy,numpy", "numpy,pandas,numpy=1.26.4", "NumPy,numpy"]) {
			expect(install({ package: bad })).toEqual({ kind: "invalid", reason: "duplicate-package" });
		}
	});

	it("takes the version parameter only for a single package", () => {
		expect(install({ package: "numpy,pandas", version: "1.26.4" })).toEqual({
			kind: "invalid",
			reason: "invalid-version",
		});
		expect(install({ package: "numpy=1.26.4", version: "1.26.4" })).toEqual({
			kind: "invalid",
			reason: "invalid-version",
		});
	});

	it("rejects a link without a package", () => {
		expect(install({})).toEqual({ kind: "invalid", reason: "missing-package" });
		expect(install({ package: "   ", source: "dot-org" })).toEqual({
			kind: "invalid",
			reason: "missing-package",
			source: "dot-org",
		});
	});

	it("rejects a package that is not a plain package name", () => {
		for (const bad of [
			"--override-channels",
			"numpy>=1.24",
			"conda-forge::numpy",
			"num py",
			"numpy\n--all",
			"/tmp/pkg.tar.bz2",
			"https://evil.example/pkg.conda",
			"a".repeat(257),
		]) {
			expect(install({ package: bad })).toEqual({ kind: "invalid", reason: "invalid-package" });
		}
	});

	it("rejects a version with whitespace or operators", () => {
		for (const bad of ["1.26 4", ">=1.24", "1.24,<2", "1.*", "1.2|1.3", "=1.2", "-1"]) {
			expect(install({ package: "numpy", version: bad })).toEqual({
				kind: "invalid",
				reason: "invalid-version",
			});
		}
	});

	it("rejects a flag-like channel or one on this device", () => {
		for (const bad of ["--override-channels", "file:///tmp/channel", "/tmp/channel", "~/c"]) {
			expect(install({ package: "numpy", channel: bad })).toEqual({
				kind: "invalid",
				reason: "invalid-channel",
			});
		}
	});

	it("rejects the Windows and network paths conda reads as local", () => {
		for (const bad of [
			"\\\\attacker.example\\share\\channel",
			"\\\\?\\C:\\channels\\evil",
			"//attacker.example/share",
			"C:\\channels",
			"c:/channels",
			"FILE:///tmp/channel",
			"../channel",
		]) {
			expect(install({ package: "numpy", channel: bad })).toEqual({
				kind: "invalid",
				reason: "invalid-channel",
			});
		}
	});

	it("rejects a channel with invisible or non-ASCII characters", () => {
		for (const bad of [
			"\u0085file:///tmp/channel",
			"\u001cfile:///tmp/channel",
			"\u200bconda-forge",
			"conda-forge\u00a0--override-channels",
		]) {
			expect(install({ package: "numpy", channel: bad })).toEqual({
				kind: "invalid",
				reason: "invalid-channel",
			});
		}
	});

	it("accepts only http(s) channel URLs", () => {
		expect(
			install({ package: "numpy", channel: "https://repo.anaconda.cloud/repo/main-x" }),
		).toMatchObject({ kind: "install", channel: "https://repo.anaconda.cloud/repo/main-x" });
		expect(install({ package: "numpy", channel: "s3://bucket/channel" })).toEqual({
			kind: "invalid",
			reason: "invalid-channel",
		});
	});

	it("rejects a package or version that conda would read as a package file", () => {
		for (const bad of ["evil.conda", "evil.tar.bz2", "EVIL.TAR.BZ2"]) {
			expect(install({ package: bad })).toEqual({ kind: "invalid", reason: "invalid-package" });
		}
		for (const bad of ["1.0.conda", "1.0.tar.bz2"]) {
			expect(install({ package: "numpy", version: bad })).toEqual({
				kind: "invalid",
				reason: "invalid-version",
			});
		}
	});

	it("rejects actions other than install", () => {
		expect(readPackageInstallLink({ packageAction: "remove", package: "numpy" })).toEqual({
			kind: "invalid",
			reason: "unsupported-action",
		});
		expect(readPackageInstallLink({ package: "numpy" })).toEqual({
			kind: "invalid",
			reason: "unsupported-action",
		});
	});
});

describe("packageInstallLinkTelemetry", () => {
	it("reports what a link carried, never its package or channel", () => {
		const link = install({
			package: "numpy",
			version: "1.26.4",
			channel: "main",
			source: "dot-org",
		});
		expect(packageInstallLinkTelemetry(link!)).toEqual({
			event: "package-install-link-received",
			data: { packageCount: 1, hasVersion: true, hasChannel: true, source: "dot-org" },
		});
		expect(packageInstallLinkTelemetry(install({ package: "numpy" })!)).toEqual({
			event: "package-install-link-received",
			data: { packageCount: 1, hasVersion: false, hasChannel: false, source: "none" },
		});
	});

	it("reports how many packages a link carried and whether any was pinned", () => {
		expect(packageInstallLinkTelemetry(install({ package: "numpy,pandas=2.2.3" })!)).toEqual({
			event: "package-install-link-received",
			data: { packageCount: 2, hasVersion: true, hasChannel: false, source: "none" },
		});
	});

	it("reports a rejection by its reason, and an unknown source only as other", () => {
		const link = install({ package: "numpy", channel: "--x", source: "evil.example?user=me" });
		expect(packageInstallLinkTelemetry(link!)).toEqual({
			event: "package-install-link-rejected",
			data: { reason: "invalid-channel", source: "other" },
		});
	});
});
