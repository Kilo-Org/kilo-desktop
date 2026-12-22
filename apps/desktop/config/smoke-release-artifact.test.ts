import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { KILO_CLI_MACOS_SIGNATURE_REQUIREMENT } from "./signing.js";
import {
	assertWindowsAuthenticodeBatchResult,
	assertWindowsAuthenticodeSignature,
	findBundledMacKiloCliBinaries,
	findReleaseUpdateArtifact,
	macKiloCliSignatureCheck,
	seedDataCollectionOptOut,
	smokeReleaseArtifact,
	spawnReleaseCandidate,
	windowsAuthenticodeBatchCheck,
	windowsAuthenticodeCheck,
	windowsProcessTreeKill,
} from "./smoke-release-artifact.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
	);
});

async function temporaryMakeDirectory(): Promise<string> {
	const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-release-smoke-"));
	temporaryDirectories.push(directory);
	return directory;
}

it("launches the candidate without the runner's OIDC request credentials", async () => {
	const script = `
		const assert = require("node:assert/strict");
		const names = Object.keys(process.env).map((key) => key.toUpperCase());
		assert.ok(!names.includes("ACTIONS_ID_TOKEN_REQUEST_URL"));
		assert.ok(!names.includes("ACTIONS_ID_TOKEN_REQUEST_TOKEN"));
		assert.ok(!names.includes("GITHUB_PATH"));
		assert.equal(process.env.KILO_RELEASE_SMOKE_READY_FILE, "fixture-ready");
	`;
	const child = spawnReleaseCandidate(process.execPath, ["-e", script], "fixture-ready", {
		...process.env,
		ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example.invalid",
		actions_id_token_request_token: "synthetic-oidc-value",
		GITHUB_PATH: "fixture-runner-path-file",
	});
	await expect(once(child, "exit")).resolves.toEqual([0, null]);
});

describe("release update artifact selection", () => {
	it("selects the macOS ZIP consumed by Squirrel.Mac", async () => {
		const makeDirectory = await temporaryMakeDirectory();
		const artifact = path.join(makeDirectory, "zip", "darwin", "arm64", "Kilo Preview.zip");
		await mkdir(path.dirname(artifact), { recursive: true });
		await writeFile(artifact, "zip");

		await expect(findReleaseUpdateArtifact(makeDirectory, "darwin")).resolves.toBe(artifact);
	});

	it("selects the full Windows NuGet package consumed by Squirrel", async () => {
		const makeDirectory = await temporaryMakeDirectory();
		const artifact = path.join(makeDirectory, "squirrel.windows", "x64", "Kilo-1.2.3-full.nupkg");
		await mkdir(path.dirname(artifact), { recursive: true });
		await Promise.all([
			writeFile(artifact, "full"),
			writeFile(path.join(path.dirname(artifact), "Kilo-1.2.3-delta.nupkg"), "delta"),
		]);

		await expect(findReleaseUpdateArtifact(makeDirectory, "win32")).resolves.toBe(artifact);
	});

	it("rejects a release without exactly one platform update payload", async () => {
		const makeDirectory = await temporaryMakeDirectory();

		await expect(findReleaseUpdateArtifact(makeDirectory, "darwin")).rejects.toThrow(
			"Expected exactly one macOS update ZIP",
		);
	});
});

describe("release smoke platforms", () => {
	it.each(["linux", "freebsd"] as const)("refuses to smoke-test %s artifacts", async (platform) => {
		await expect(smokeReleaseArtifact(platform)).rejects.toThrow(
			`Release artifact smoke testing is unsupported on ${platform}.`,
		);
	});
});

describe("release smoke profile", () => {
	it("opts the fresh profile out of data collection so the smoke launch sends no telemetry", async () => {
		const userDataDirectory = path.join(await temporaryMakeDirectory(), "user-data");

		await seedDataCollectionOptOut(userDataDirectory);

		const preferences = JSON.parse(
			await readFile(path.join(userDataDirectory, "preferences.json"), "utf8"),
		);
		expect(preferences).toEqual({ allowDataCollection: false });
	});
});

describe("Windows smoke app termination", () => {
	it("force-kills the whole process tree so helpers and sidecars release payload files", () => {
		expect(windowsProcessTreeKill(4242)).toEqual({
			file: "taskkill",
			args: ["/PID", "4242", "/T", "/F"],
		});
	});
});

describe("Windows Authenticode smoke check", () => {
	it("verifies signatures with PowerShell 7 instead of Windows PowerShell 5.1", () => {
		const check = windowsAuthenticodeCheck("C:\\Kilo Preview.exe");

		expect(check.file).toBe("pwsh");
		expect(check.env.KILO_RELEASE_SMOKE_EXECUTABLE).toBe("C:\\Kilo Preview.exe");
		expect(check.env.PSModulePath).toBeUndefined();
	});

	it("batches .pyd signature checks into a single PowerShell 7 invocation via stdin", () => {
		const files = ["C:\\app\\resources\\bridge\\python\\DLLs\\_ctypes.pyd", "C:\\app\\_queue.pyd"];
		const check = windowsAuthenticodeBatchCheck(files);

		expect(check.file).toBe("pwsh");
		expect(JSON.parse(check.input)).toEqual(files);
	});

	it("sends non-ASCII paths as ASCII JSON escapes, independent of the console code page", () => {
		const files = ["C:\\Users\\Rômulo\\app\\_ctypes.pyd", "C:\\アプリ\\_rust.pyd"];
		const check = windowsAuthenticodeBatchCheck(files);

		expect(check.input).toMatch(/^[\x20-\x7e]*$/);
		expect(JSON.parse(check.input)).toEqual(files);
	});

	it("accepts a signature trusted by Windows", () => {
		expect(() =>
			assertWindowsAuthenticodeSignature({
				Status: "Valid",
				StatusMessage: "Signature verified.",
				SignerThumbprint: "0123456789ABCDEF",
			}),
		).not.toThrow();
	});

	it("accepts an intact signature from the configured internal PKI", () => {
		expect(() =>
			assertWindowsAuthenticodeSignature({
				Status: "UnknownError",
				StatusMessage:
					"A certificate chain processed, but terminated in a root certificate which is not trusted by the trust provider.",
				SignerThumbprint: "0123456789ABCDEF",
			}),
		).not.toThrow();
	});

	it.each([
		{ Status: "NotSigned", StatusMessage: "The file is not digitally signed." },
		{ Status: "HashMismatch", StatusMessage: "The contents have been altered." },
		{
			Status: "UnknownError",
			StatusMessage:
				"A certificate chain processed, but terminated in a root certificate which is not trusted by the trust provider.",
			SignerThumbprint: null,
		},
		{
			Status: "UnknownError",
			StatusMessage: "The revocation function was unable to check revocation.",
			SignerThumbprint: "0123456789ABCDEF",
		},
	])("rejects $Status: $StatusMessage", (signature) => {
		expect(() => assertWindowsAuthenticodeSignature(signature)).toThrow(
			`Invalid Authenticode signature: ${signature.Status}`,
		);
	});
});

describe("Windows Authenticode batch result", () => {
	const appDirectory = path.join("C:", "app");
	const ctypes = path.join(appDirectory, "resources", "bridge", "_ctypes.pyd");
	const rust = path.join(appDirectory, "resources", "bridge", "_rust.pyd");
	const valid = { Status: "Valid", StatusMessage: "Signature verified.", SignerThumbprint: "AB" };

	it("accepts one valid signature per file", () => {
		const stdout = JSON.stringify([
			{ Path: ctypes, ...valid },
			{ Path: rust, ...valid },
		]);

		expect(() =>
			assertWindowsAuthenticodeBatchResult(appDirectory, [ctypes, rust], stdout),
		).not.toThrow();
	});

	it("fails when PowerShell returns fewer results than files", () => {
		const stdout = JSON.stringify([{ Path: ctypes, ...valid }]);

		expect(() =>
			assertWindowsAuthenticodeBatchResult(appDirectory, [ctypes, rust], stdout),
		).toThrow("Expected 2 Authenticode signature results; got 1.");
	});

	it("fails when a same-length result swaps in another file for an unsigned one", () => {
		const stdout = JSON.stringify([
			{ Path: ctypes, ...valid },
			{ Path: ctypes, ...valid },
		]);

		expect(() =>
			assertWindowsAuthenticodeBatchResult(appDirectory, [ctypes, rust], stdout),
		).toThrow(
			`${path.join("resources", "bridge", "_rust.pyd")}: Authenticode result 1 is malformed or for a different file.`,
		);
	});

	it("fails on a result without a path instead of masking the error", () => {
		const stdout = JSON.stringify([{ ...valid }]);

		expect(() => assertWindowsAuthenticodeBatchResult(appDirectory, [ctypes], stdout)).toThrow(
			"Authenticode result 0 is malformed or for a different file.",
		);
	});

	it("names the unsigned file relative to the app directory", () => {
		const stdout = JSON.stringify([
			{ Path: ctypes, ...valid },
			{ Path: rust, Status: "NotSigned", StatusMessage: "The file is not digitally signed." },
		]);

		expect(() =>
			assertWindowsAuthenticodeBatchResult(appDirectory, [ctypes, rust], stdout),
		).toThrow(
			`${path.join("resources", "bridge", "_rust.pyd")}: Invalid Authenticode signature: NotSigned`,
		);
	});
});

describe("macOS bundled Kilo CLI signature check", () => {
	it("finds bundled macOS Kilo CLI binaries and builds the codesign requirement check", async () => {
		const root = await temporaryMakeDirectory();
		const appBundle = path.join(root, "Kilo.app");
		const binary = path.join(
			appBundle,
			"Contents",
			"Resources",
			"kilo",
			"darwin-arm64",
			"bin",
			"kilo",
		);
		await mkdir(path.dirname(binary), { recursive: true });
		await writeFile(binary, "mach-o");
		await writeFile(
			path.join(appBundle, "Contents", "Resources", "kilo", "darwin-arm64", "manifest.json"),
			"{}",
		);

		await expect(findBundledMacKiloCliBinaries(appBundle)).resolves.toEqual([binary]);
		expect(macKiloCliSignatureCheck(binary)).toEqual({
			file: "codesign",
			args: ["--verify", "--strict", `-R=${KILO_CLI_MACOS_SIGNATURE_REQUIREMENT}`, binary],
		});
	});

	it("fails closed when the packaged macOS app is missing its bundled Kilo CLI binary", async () => {
		const root = await temporaryMakeDirectory();
		const appBundle = path.join(root, "Kilo.app");
		await mkdir(path.join(appBundle, "Contents", "Resources", "kilo", "darwin-arm64"), {
			recursive: true,
		});

		await expect(findBundledMacKiloCliBinaries(appBundle)).rejects.toThrow(
			"missing the bundled macOS Kilo CLI binary",
		);
	});
});
