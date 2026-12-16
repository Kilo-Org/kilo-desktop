/**
 * Stages the bridge payload for the current platform into resources/bridge/.
 *
 * The payload comes from an installed npm package
 * (@anaconda/desktop-bridge-payload-<os>-<cpu>) which contains a full
 * relocatable Python + conda runtime. Staging copies it into the plugin's
 * resources directory so Electron Forge can bundle it as extraResources.
 *
 * The staged output is:
 *   resources/bridge/manifest.json
 *   resources/bridge/python/...
 *   resources/bridge/...
 *
 * Staging also adds one file of its own, `python/condarc.d/kilo-desktop-ssl-verify.yml`
 * (see {@link applySslVerifyDefault}).
 */

import { accessSync, constants, existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
	getNativeInventory,
	isBridgePayloadManifest,
	readStagedManifest,
	resolveInstalledPayload,
	type BridgePayloadManifest,
} from "./bridge-artifacts";

export interface StageBridgeOptions {
	/** Root directory for staged bridge resources (e.g., `plugins/environments/resources/bridge`). */
	readonly resourceRoot: string;
	/** Override: path to a local bridge payload directory (skips npm resolution). */
	readonly sourcePath?: string;
	/** Override platform detection. */
	readonly platform?: NodeJS.Platform;
	/** Override arch detection. */
	readonly arch?: NodeJS.Architecture;
}

export interface StageBridgeResult {
	readonly staged: boolean;
	readonly payloadRoot: string;
	readonly version: string;
}

interface StagedState {
	readonly bridge_version: string;
	readonly staged_at: string;
	readonly source: string;
}

function stateFilePath(resourceRoot: string): string {
	return path.join(resourceRoot, ".staged-state.json");
}

/**
 * The bundled conda's `$CONDA_ROOT/condarc.d`. `CONDA_ROOT` defaults to the
 * interpreter's `sys.prefix`, which is the payload's `python/` directory on
 * every platform (`python/bin/python3.11`, `python/python.exe`). The payload
 * already ships its own rule there (`anaconda-desktop-bridge.yml`).
 */
const PAYLOAD_CONDARC_D = path.join("python", "condarc.d");
const SSL_VERIFY_DEFAULT_FILE = "kilo-desktop-ssl-verify.yml";
const SSL_VERIFY_DEFAULT = `# Written by kilo-desktop's stage-bridge.ts. Remove once the bridge payload ships this default.
# Validates TLS against the operating-system certificate store instead of the bundled
# certifi list, so HTTPS-inspecting corporate proxies with an OS-trusted CA work.
ssl_verify: truststore
`;
const SETS_SSL_VERIFY = /^ssl_verify\s*:/m;

/**
 * Makes the bundled conda trust the operating-system certificate store.
 *
 * Interim: this belongs to the payload build, next to its own `condarc.d`
 * rule; once a payload sets `ssl_verify` itself, this steps aside (and should
 * be deleted).
 *
 * `$CONDA_ROOT` files sit below the user's in conda's search path, so a
 * user's `ssl_verify` in `~/.condarc`, `$CONDARC` or `CONDA_SSL_VERIFY` still
 * wins. An environment variable was rejected because it overrides every
 * config file.
 *
 * Trust policy, not just precedence: system-wide files (`C:\ProgramData\conda`,
 * `/etc/conda`) rank below `$CONDA_ROOT`, so an admin's machine-wide
 * `ssl_verify` pinned to a narrow CA bundle is replaced by every root in the
 * OS store, silently. Admins keep theirs by marking it `#!final` (conda then
 * ignores later files) or setting it per user or through `CONDARC`.
 *
 * Runs on every staging, including an already-staged payload, so staged
 * directories from before this change pick it up.
 */
async function applySslVerifyDefault(resourceRoot: string): Promise<void> {
	const condarcD = path.join(resourceRoot, PAYLOAD_CONDARC_D);
	if (!existsSync(condarcD)) {
		throw new Error(
			`Bridge payload has no ${PAYLOAD_CONDARC_D} directory, so its conda root moved; ` +
				`update PAYLOAD_CONDARC_D in stage-bridge.ts: ${resourceRoot}`,
		);
	}
	const target = path.join(condarcD, SSL_VERIFY_DEFAULT_FILE);
	const payloadFiles = (await readdir(condarcD)).filter(
		(name) => name !== SSL_VERIFY_DEFAULT_FILE && /\.ya?ml$/.test(name),
	);
	for (const name of payloadFiles) {
		const content = await readFile(path.join(condarcD, name), "utf8");
		if (SETS_SSL_VERIFY.test(content)) {
			console.warn(
				`Bridge payload already sets ssl_verify in ${PAYLOAD_CONDARC_D}/${name}; ` +
					`not writing ${SSL_VERIFY_DEFAULT_FILE}. Remove applySslVerifyDefault from stage-bridge.ts.`,
			);
			await rm(target, { force: true });
			return;
		}
	}
	await writeFile(target, SSL_VERIFY_DEFAULT);
}

/**
 * Read and validate a manifest.json. Unlike {@link readStagedManifest}, which
 * returns null so callers can fall back, staging treats a malformed manifest as
 * fatal: we are about to copy this payload into the app bundle, so shipping one
 * we cannot understand is worse than failing the build.
 */
async function readManifest(manifestPath: string): Promise<BridgePayloadManifest> {
	const parsed: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
	if (!isBridgePayloadManifest(parsed)) {
		throw new Error(`Bridge payload manifest is malformed: ${manifestPath}`);
	}
	return parsed;
}

async function isAlreadyStaged(resourceRoot: string, version: string): Promise<boolean> {
	const statePath = stateFilePath(resourceRoot);
	if (!existsSync(statePath)) return false;
	try {
		const raw = await readFile(statePath, "utf8");
		const state: StagedState = JSON.parse(raw);
		if (state.bridge_version !== version) return false;
	} catch {
		return false;
	}
	// The version marker matches — but a partial clean could have removed the
	// actual payload while leaving the marker behind. Cross-check that the
	// launch contract and interpreter are still on disk so we never report
	// "already staged" over a broken directory.
	const manifest = readStagedManifest(resourceRoot);
	if (!manifest) return false;
	const launchEntry = manifest.launch[0];
	if (!launchEntry) return false;
	const launchPath = path.join(resourceRoot, launchEntry);
	if (!existsSync(launchPath)) return false;
	if (!existsSync(path.join(resourceRoot, PAYLOAD_CONDARC_D))) return false;
	// Verify the binary is executable — pnpm can strip +x bits during
	// install, which would leave a "staged" payload that cannot launch.
	// Note: on Windows X_OK is not a meaningful check (Node treats it as F_OK),
	// which is fine — the existsSync above is the real assertion there.
	try {
		accessSync(launchPath, constants.X_OK);
	} catch {
		return false;
	}
	return true;
}

/**
 * Stage the bridge payload for the current platform.
 *
 * - If `sourcePath` is set (via `BRIDGE_PAYLOAD` env var), copies from there.
 * - Otherwise resolves the installed npm payload package.
 * - Idempotent: skips if the staged version matches.
 */
export async function stageBridge(options: StageBridgeOptions): Promise<StageBridgeResult> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;

	let payloadRoot: string;
	let version: string;
	let source: string;

	if (options.sourcePath) {
		// Local override
		payloadRoot = options.sourcePath;
		const manifestPath = path.join(payloadRoot, "manifest.json");
		if (!existsSync(manifestPath)) {
			throw new Error(`BRIDGE_PAYLOAD path does not contain a manifest.json: ${payloadRoot}`);
		}
		const manifest = await readManifest(manifestPath);
		version = manifest.bridge_version;
		source = `local:${payloadRoot}`;
	} else {
		// Resolve from npm package
		const payload = resolveInstalledPayload(platform, arch);
		if (!payload) {
			// No payload package for this platform — skip gracefully.
			// Published targets are listed in PAYLOAD_PACKAGES (bridge-artifacts.ts);
			// anything else (e.g. win32-arm64) has no payload yet.
			console.log(`No bridge payload package available for ${platform}/${arch} — skipping.`);
			return { staged: false, payloadRoot: options.resourceRoot, version: "none" };
		}
		payloadRoot = payload.payloadRoot;
		version = payload.manifest.bridge_version;
		source = `npm:${payload.packageName}@${version}`;
	}

	// Idempotency check
	if (await isAlreadyStaged(options.resourceRoot, version)) {
		console.log(`Bridge payload v${version} already staged — skipping.`);
		await applySslVerifyDefault(options.resourceRoot);
		return { staged: false, payloadRoot: options.resourceRoot, version };
	}

	console.log(`Staging bridge payload v${version} from ${source}`);

	// Clean and copy
	await rm(options.resourceRoot, { recursive: true, force: true });
	await mkdir(options.resourceRoot, { recursive: true });
	await cp(payloadRoot, options.resourceRoot, { recursive: true });

	// Restore executable permissions on binaries. pnpm's content-addressable
	// store and hardlinking can strip the +x bit from files in npm packages,
	// so we explicitly chmod the entries listed in the manifest's native binary
	// inventory (`natives`, or the legacy `macho` field on pre-rename payloads).
	//
	// Skipped on Windows: Node's chmod there only toggles the read-only
	// attribute, so walking a ~100-entry inventory would cost a stat + syscall
	// per file for no benefit. Execute permission is not a concept NTFS applies
	// to .exe/.dll the way POSIX does to ELF/Mach-O.
	const stagedManifestPath = path.join(options.resourceRoot, "manifest.json");
	const stagedManifest = await readManifest(stagedManifestPath);
	const nativeBinaries = getNativeInventory(stagedManifest);
	if (nativeBinaries.length === 0) {
		// Every published payload ships an inventory. An empty one means the
		// payload was built with a field name this code does not know about, and
		// would leave the runtime unexecutable on POSIX — warn loudly rather than
		// silently chmod'ing nothing and failing later at spawn() with EACCES.
		//
		// The consequence differs by platform, so the message does too: on
		// Windows the chmod pass is skipped entirely, so promising that the launch
		// entry point will still be made executable would be untrue.
		const consequence =
			platform === "win32"
				? `No permissions will be adjusted (the chmod pass does not run on Windows).`
				: `Only the launch entry point will be made executable.`;
		console.warn(
			`Bridge payload v${version} has no native binary inventory (neither ` +
				`\`natives\` nor \`macho\` in ${stagedManifestPath}). ${consequence}`,
		);
	}
	if (platform !== "win32") {
		const executables = new Set([
			...(stagedManifest.launch[0] ? [stagedManifest.launch[0]] : []),
			...nativeBinaries,
		]);
		await Promise.all(
			[...executables]
				.map((relative) => path.join(options.resourceRoot, relative))
				.filter((abs) => existsSync(abs))
				.map((abs) => chmod(abs, 0o755)),
		);
	}

	await applySslVerifyDefault(options.resourceRoot);

	// Write state file for idempotency
	const state: StagedState = {
		bridge_version: version,
		staged_at: new Date().toISOString(),
		source,
	};
	await writeFile(stateFilePath(options.resourceRoot), `${JSON.stringify(state, null, "\t")}\n`);

	console.log(`Bridge payload staged at: ${options.resourceRoot}`);
	return { staged: true, payloadRoot: options.resourceRoot, version };
}
