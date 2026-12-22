import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { execa } from "execa";

import { getAppIdentity } from "./app-identity.js";
import { getReleaseTrack } from "./release.js";
import { isBundledMacKiloCli, KILO_CLI_MACOS_SIGNATURE_REQUIREMENT } from "./signing.js";
import { findWindowsPydFiles } from "./windows-sign.js";
import { assertVcRuntimeBundled } from "./windows-vc-runtime.js";

const desktopRoot = path.resolve(import.meta.dirname, "..");
const makeDirectory = path.join(desktopRoot, "out", "make");
const readyTimeoutMs = 90_000;

interface WindowsAuthenticodeSignature {
	readonly Status: string;
	readonly StatusMessage: string;
	readonly SignerThumbprint?: string | null;
}

const internalPkiTrustError = "terminated in a root certificate which is not trusted";

export function assertWindowsAuthenticodeSignature(signature: WindowsAuthenticodeSignature): void {
	const isValid = signature.Status === "Valid";
	const isTrustedInternalSignature =
		signature.Status === "UnknownError" &&
		Boolean(signature.SignerThumbprint) &&
		signature.StatusMessage.includes(internalPkiTrustError);
	if (!isValid && !isTrustedInternalSignature) {
		throw new Error(
			`Invalid Authenticode signature: ${signature.Status} ${signature.StatusMessage}`,
		);
	}
}

export function windowsAuthenticodeCheck(executable: string): {
	file: string;
	args: string[];
	env: NodeJS.ProcessEnv;
} {
	return {
		file: "pwsh",
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			"$signature = Get-AuthenticodeSignature -LiteralPath $env:KILO_RELEASE_SMOKE_EXECUTABLE; [PSCustomObject]@{ Status = $signature.Status.ToString(); StatusMessage = $signature.StatusMessage; SignerThumbprint = $signature.SignerCertificate.Thumbprint } | ConvertTo-Json -Compress",
		],
		env: { KILO_RELEASE_SMOKE_EXECUTABLE: executable },
	};
}

/**
 * PowerShell decodes stdin and encodes stdout with the console code page, not
 * UTF-8, so both directions stay pure ASCII: non-ASCII path characters travel as
 * JSON `\uXXXX` escapes.
 */
function toAsciiJson(value: unknown): string {
	return JSON.stringify(value).replace(
		/[\u0080-\uffff]/g,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

export function windowsAuthenticodeBatchCheck(files: readonly string[]): {
	file: string;
	args: string[];
	input: string;
} {
	return {
		file: "pwsh",
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			"$files = [Console]::In.ReadToEnd() | ConvertFrom-Json; @($files | ForEach-Object { $signature = Get-AuthenticodeSignature -LiteralPath $_; [PSCustomObject]@{ Path = $_; Status = $signature.Status.ToString(); StatusMessage = $signature.StatusMessage; SignerThumbprint = $signature.SignerCertificate.Thumbprint } }) | ConvertTo-Json -Compress -AsArray -EscapeHandling EscapeNonAscii",
		],
		input: toAsciiJson(files),
	};
}

/**
 * Executables in the full nupkg that Windows runs on launch or update. Squirrel
 * installs `Squirrel.exe` as Update.exe and the execution stub as the root
 * launcher the shortcuts start; Smart App Control blocks launch if either is
 * unsigned.
 */
function windowsSignedPayloadFiles(executableName: string): readonly string[] {
	return [`${executableName}.exe`, `${executableName}_ExecutionStub.exe`, "Squirrel.exe"];
}

async function assertWindowsFileSigned(file: string): Promise<void> {
	const authenticode = windowsAuthenticodeCheck(file);
	const { stdout } = await execa(authenticode.file, authenticode.args, { env: authenticode.env });
	try {
		assertWindowsAuthenticodeSignature(JSON.parse(stdout) as WindowsAuthenticodeSignature);
	} catch (error) {
		throw new Error(`${path.basename(file)}: ${(error as Error).message}`, { cause: error });
	}
}

function isBatchSignatureFor(value: unknown, file: string): value is WindowsAuthenticodeSignature {
	if (typeof value !== "object" || value === null) return false;
	const { Path, Status, StatusMessage } = value as Record<string, unknown>;
	return Path === file && typeof Status === "string" && typeof StatusMessage === "string";
}

/**
 * Checks the JSON that `windowsAuthenticodeBatchCheck` prints for `files`: one
 * accepted signature per file, in request order (ForEach-Object preserves it), so
 * a skipped, duplicated, or unrelated result cannot stand in for an unsigned file.
 */
export function assertWindowsAuthenticodeBatchResult(
	appDirectory: string,
	files: readonly string[],
	stdout: string,
): void {
	const signatures: unknown = JSON.parse(stdout);
	if (!Array.isArray(signatures) || signatures.length !== files.length) {
		throw new Error(
			`Expected ${files.length} Authenticode signature results; got ${Array.isArray(signatures) ? signatures.length : "a non-array"}.`,
		);
	}
	files.forEach((file, index) => {
		const relative = path.relative(appDirectory, file);
		const signature: unknown = signatures[index];
		if (!isBatchSignatureFor(signature, file)) {
			throw new Error(
				`${relative}: Authenticode result ${index} is malformed or for a different file.`,
			);
		}
		try {
			assertWindowsAuthenticodeSignature(signature);
		} catch (error) {
			throw new Error(`${relative}: ${(error as Error).message}`, { cause: error });
		}
	});
}

async function assertWindowsPydFilesSigned(appDirectory: string): Promise<void> {
	const pydFiles = await findWindowsPydFiles(appDirectory);
	// Both Windows architectures ship the conda bridge, whose CPython carries .pyd
	// modules, and packaging fails without it; none here means the payload is gone.
	if (pydFiles.length === 0) {
		throw new Error(
			`No .pyd files found under ${appDirectory}; the bundled conda bridge is missing.`,
		);
	}
	const check = windowsAuthenticodeBatchCheck(pydFiles);
	const { stdout } = await execa(check.file, check.args, { input: check.input });
	assertWindowsAuthenticodeBatchResult(appDirectory, pydFiles, stdout);
}

async function walkFiles(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { withFileTypes: true });
	const files = await Promise.all(
		entries.map((entry) => {
			const entryPath = path.join(directory, entry.name);
			return entry.isDirectory() ? walkFiles(entryPath) : [entryPath];
		}),
	);
	return files.flat();
}

export async function findReleaseUpdateArtifact(
	directory: string,
	platform: NodeJS.Platform,
): Promise<string> {
	const files = await walkFiles(directory);
	const description = platform === "darwin" ? "macOS update ZIP" : "Windows full NuGet package";
	const matches = files.filter((file) =>
		platform === "darwin" ? file.endsWith(".zip") : file.endsWith("-full.nupkg"),
	);
	if (matches.length !== 1) {
		throw new Error(`Expected exactly one ${description}; found ${matches.length}.`);
	}
	return matches[0]!;
}

async function findFile(directory: string, fileName: string): Promise<string> {
	const match = (await walkFiles(directory)).find(
		(file) => path.basename(file).toLowerCase() === fileName.toLowerCase(),
	);
	if (!match) throw new Error(`Could not find ${fileName} in the extracted update payload.`);
	return match;
}

export async function findBundledMacKiloCliBinaries(appBundle: string): Promise<string[]> {
	const resources = path.join(appBundle, "Contents", "Resources", "kilo");
	let files: string[];
	try {
		files = await walkFiles(resources);
	} catch {
		throw new Error(`Packaged app is missing bundled Kilo CLI directory (${resources}).`);
	}
	const matches = files.filter((file) => isBundledMacKiloCli(file)).sort();
	if (matches.length === 0) {
		throw new Error(
			`Packaged app is missing the bundled macOS Kilo CLI binary under ${resources}.`,
		);
	}
	return matches;
}

export function macKiloCliSignatureCheck(binaryPath: string): {
	file: string;
	args: string[];
} {
	return {
		file: "codesign",
		args: ["--verify", "--strict", `-R=${KILO_CLI_MACOS_SIGNATURE_REQUIREMENT}`, binaryPath],
	};
}

/**
 * Verifies the bundled macOS Kilo CLI retains its `ai.kilo.cli` designated
 * signature requirement so macOS Keychain UTS custody stays compatible with
 * standalone Kilo CLI and VS Code.
 */
async function assertBundledMacKiloCliSignature(appBundle: string): Promise<void> {
	const binaries = await findBundledMacKiloCliBinaries(appBundle);
	for (const binary of binaries) {
		const check = macKiloCliSignatureCheck(binary);
		// Sequential keeps the failing binary obvious in the log.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		await execa(check.file, check.args);
	}
}

// koffi is a fail-closed native dependency: if its prebuilt @koromix addon is not
// hoisted by `pnpm deploy` and unpacked from app.asar, the packaged main process
// cannot load it and notebook daemon peer authentication silently denies every
// daemon while the app still boots. Nothing else in CI exercises this path, so
// assert the addon physically ships in the packaged tree.
async function assertNativePeerCredentialAddon(resourcesDirectory: string): Promise<void> {
	const unpacked = path.join(resourcesDirectory, "app.asar.unpacked");
	let files: string[];
	try {
		files = await walkFiles(unpacked);
	} catch {
		throw new Error(
			`Packaged app is missing app.asar.unpacked (${unpacked}); koffi's native addon cannot load and notebook peer authentication would deny every daemon.`,
		);
	}
	const addon = files.find(
		(file) =>
			path.basename(file) === "koffi.node" && file.includes(`${path.sep}@koromix${path.sep}`),
	);
	if (!addon) {
		throw new Error(
			"Packaged app is missing koffi's @koromix native addon under app.asar.unpacked; " +
				"notebook daemon peer authentication would fail closed and deny every daemon.",
		);
	}
}

/**
 * The smoke launch boots the shipped binary on a fresh profile, where consent
 * defaults on, so every publish would report a new anonymous production user.
 * Saving the user's opt-out keeps it out of PostHog, Sentry, and subprocess
 * telemetry. Must match PreferencesStore's electron-store file and key
 * (`src/main/platform/PreferencesStore.ts`); a rename silently re-enables it.
 */
export async function seedDataCollectionOptOut(userDataDirectory: string): Promise<void> {
	await mkdir(userDataDirectory, { recursive: true });
	await writeFile(
		path.join(userDataDirectory, "preferences.json"),
		JSON.stringify({ allowDataCollection: false }),
	);
}

async function waitForReadyFile(file: string, child: ReturnType<typeof spawn>): Promise<void> {
	const deadline = Date.now() + readyTimeoutMs;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(`Release app exited before startup completed (exit code ${child.exitCode}).`);
		}
		try {
			await access(file);
			return;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
	}
	throw new Error(`Release app did not complete startup within ${readyTimeoutMs / 1000} seconds.`);
}

/**
 * On Windows `child.kill()` terminates only the main Electron process. Its GPU,
 * network, and renderer helpers and the sidecars it spawned keep running with
 * handles open on the extracted payload and user-data directory, which makes the
 * temporary-directory cleanup fail with EPERM/EBUSY. Kill the tree while the
 * parent is still alive, because taskkill cannot find orphaned descendants.
 */
export function windowsProcessTreeKill(pid: number): { file: string; args: string[] } {
	return { file: "taskkill", args: ["/PID", String(pid), "/T", "/F"] };
}

function hasExited(child: ReturnType<typeof spawn>): boolean {
	return child.exitCode !== null || child.signalCode !== null;
}

async function terminate(
	child: ReturnType<typeof spawn>,
	platform: NodeJS.Platform,
): Promise<void> {
	if (hasExited(child)) return;
	const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	if (platform === "win32" && child.pid !== undefined) {
		const treeKill = windowsProcessTreeKill(child.pid);
		await execa(treeKill.file, treeKill.args, { reject: false });
	} else {
		child.kill();
	}
	await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 5_000))]);
	if (!hasExited(child)) child.kill("SIGKILL");
}

export function spawnReleaseCandidate(
	executable: string,
	args: string[],
	readyFile: string,
	environment: NodeJS.ProcessEnv = process.env,
): ChildProcess {
	const env: NodeJS.ProcessEnv = {
		...environment,
		CI: "true",
		KILO_RELEASE_SMOKE_READY_FILE: readyFile,
		KILO_SKIP_ONBOARDING: "1",
		ANACONDA_SKIP_KEYRING: "1",
	};
	for (const name of Object.keys(environment)) {
		const key = name.toUpperCase();
		if (
			/^(ACTIONS_ID_TOKEN_REQUEST_(URL|TOKEN)|GITHUB_(ENV|OUTPUT|PATH|STATE|STEP_SUMMARY))$/.test(
				key,
			)
		) {
			delete env[name];
		}
	}
	return spawn(executable, args, { env, stdio: "inherit" });
}

export async function smokeReleaseArtifact(platform: NodeJS.Platform): Promise<void> {
	if (platform !== "darwin" && platform !== "win32") {
		throw new Error(`Release artifact smoke testing is unsupported on ${platform}.`);
	}

	const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "kilo-release-smoke-"));
	try {
		const artifact = await findReleaseUpdateArtifact(makeDirectory, platform);
		const extractedDirectory = path.join(temporaryDirectory, "payload");
		const identity = getAppIdentity(getReleaseTrack(process.env));
		let executable: string;

		if (platform === "darwin") {
			await execa("ditto", ["-x", "-k", artifact, extractedDirectory]);
			const appBundle = path.join(extractedDirectory, `${identity.productName}.app`);
			await execa("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appBundle]);
			await assertBundledMacKiloCliSignature(appBundle);
			await execa("spctl", ["--assess", "--type", "execute", "--verbose=4", appBundle]);
			await execa("xcrun", ["stapler", "validate", appBundle]);
			await assertNativePeerCredentialAddon(path.join(appBundle, "Contents", "Resources"));
			executable = path.join(appBundle, "Contents", "MacOS", identity.productName);
		} else {
			await mkdir(extractedDirectory);
			await execa("tar", ["-xf", artifact, "-C", extractedDirectory]);
			executable = await findFile(extractedDirectory, `${identity.executableName}.exe`);
			for (const fileName of windowsSignedPayloadFiles(identity.executableName)) {
				// Sequential keeps the failing file obvious in the log.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await assertWindowsFileSigned(await findFile(extractedDirectory, fileName));
			}
			await assertWindowsPydFilesSigned(path.dirname(executable));
			await assertNativePeerCredentialAddon(path.join(path.dirname(executable), "resources"));
			// The runner has the VC++ Redistributable in System32, so booting the
			// app below cannot detect a binary that depends on it.
			await assertVcRuntimeBundled(path.dirname(executable));
		}

		const readyFile = path.join(temporaryDirectory, "ready");
		const userDataDirectory = path.join(temporaryDirectory, "user-data");
		await seedDataCollectionOptOut(userDataDirectory);
		const child = spawnReleaseCandidate(
			executable,
			[`--user-data-dir=${userDataDirectory}`],
			readyFile,
		);

		try {
			await waitForReadyFile(readyFile, child);
		} finally {
			await terminate(child, platform);
		}
	} finally {
		// Windows releases image and file handles asynchronously after a process
		// exits; rm retries EBUSY/EPERM with linear backoff (~27s worst case).
		await rm(temporaryDirectory, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 500,
		});
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await smokeReleaseArtifact(process.platform);
}
