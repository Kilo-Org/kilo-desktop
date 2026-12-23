import path from "node:path";

import { hasAzureWindowsSigningCredentials, signWindowsFile } from "./windows-sign.js";

/**
 * electron-winstaller serializes `windowsSign` options to JSON for its fake
 * signtool.exe, so a `hookFunction` is dropped; Squirrel needs a module path.
 *
 * Resolved lazily with `import.meta.dirname`: the main process bundles this
 * module through release.ts, and Vite would inline `new URL(..., import.meta.url)`
 * as a data URL that throws at app startup.
 */
export function windowsSignHookModulePath(): string {
	return path.join(import.meta.dirname, "windows-sign.ts");
}

export interface SigningEnvironment {
	readonly APPLE_API_ISSUER?: string;
	readonly APPLE_API_KEY?: string;
	readonly APPLE_API_KEY_ID?: string;
	readonly APPLE_APP_SPECIFIC_PASSWORD?: string;
	readonly APPLE_ID?: string;
	readonly APPLE_SIGNING_IDENTITY?: string;
	readonly APPLE_TEAM_ID?: string;
	readonly AZURE_CERT_NAME?: string;
	readonly AZURE_KEY_VAULT_URI?: string;
	readonly WINDOWS_CERTIFICATE_FILE?: string;
	readonly WINDOWS_CERTIFICATE_PASSWORD?: string;
}

export type OsxNotarize =
	| {
			readonly appleApiKey: string;
			readonly appleApiKeyId: string;
			readonly appleApiIssuer: string;
	  }
	| {
			readonly appleId: string;
			readonly appleIdPassword: string;
			readonly teamId: string;
	  };

export type WindowsSigning =
	| { readonly mode: "azure" }
	| {
			readonly mode: "certificate";
			readonly certificateFile: string;
			readonly certificatePassword: string;
	  }
	| { readonly mode: "none" };

export type PackagerWindowsSign =
	| { readonly hookFunction: (fileToSign: string) => Promise<void> }
	| { readonly certificateFile: string; readonly certificatePassword: string };

/**
 * Spread into the Squirrel maker config. Squirrel signs the files it creates
 * after packaging (Update.exe, the launcher stub the shortcuts start, Setup.exe),
 * so without this those ship unsigned and Smart App Control blocks launch.
 */
export type SquirrelWindowsSign =
	| { readonly windowsSign: { readonly hookModulePath: string } }
	| { readonly certificateFile: string; readonly certificatePassword: string };

/**
 * Designated code-signing requirement enforced by the Kilo CLI's macOS Keychain
 * custody check (`hasStableCliSignature`). Must match `CLI_SIGNATURE_REQUIREMENT`
 * in `Kilo-Org/kilocode`.
 */
export const KILO_CLI_MACOS_SIGNATURE_REQUIREMENT =
	'identifier "ai.kilo.cli" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "Z5788K4JT7"';

const BUNDLED_MAC_KILO_CLI_PATTERN = /(?:^|\/)Contents\/Resources\/kilo\/darwin-[^/]+\/bin\/kilo$/;

/**
 * Matches the bundled macOS Kilo CLI executable inside a packaged `.app` bundle.
 * `@kilocode/cli-darwin-*` ships pre-signed by Anaconda (`Z5788K4JT7`) with
 * `--identifier ai.kilo.cli`, Hardened Runtime, secure timestamp, and its own
 * entitlements. Letting `@electron/osx-sign` re-sign it overwrites the identifier
 * to `kilo`, breaking macOS Keychain UTS custody (`store_prerequisite_absent`).
 */
export function isBundledMacKiloCli(filePath: string): boolean {
	return BUNDLED_MAC_KILO_CLI_PATTERN.test(filePath.replaceAll("\\", "/"));
}

export type OsxSign = {
	readonly identity: string;
	readonly ignore: (filePath: string) => boolean;
};

export type WindowsSigningPlan = {
	readonly packager?: PackagerWindowsSign;
	readonly squirrel?: SquirrelWindowsSign;
	readonly postMakeSign: boolean;
};

export function resolveOsxSign(environment: SigningEnvironment = {}): OsxSign | undefined {
	const identity = environment.APPLE_SIGNING_IDENTITY?.trim();
	return identity ? { identity, ignore: isBundledMacKiloCli } : undefined;
}

export function resolveOsxNotarize(environment: SigningEnvironment = {}): OsxNotarize | undefined {
	const appleApiKey = environment.APPLE_API_KEY?.trim();
	const appleApiKeyId = environment.APPLE_API_KEY_ID?.trim();
	const appleApiIssuer = environment.APPLE_API_ISSUER?.trim();
	if (appleApiKey && appleApiKeyId && appleApiIssuer) {
		return { appleApiKey, appleApiKeyId, appleApiIssuer };
	}

	const appleId = environment.APPLE_ID?.trim();
	const appleIdPassword = environment.APPLE_APP_SPECIFIC_PASSWORD?.trim();
	const teamId = environment.APPLE_TEAM_ID?.trim();
	if (appleId && appleIdPassword && teamId) {
		return { appleId, appleIdPassword, teamId };
	}

	return undefined;
}

export function resolveWindowsSigning(environment: SigningEnvironment = {}): WindowsSigning {
	if (hasAzureWindowsSigningCredentials(environment)) {
		return { mode: "azure" };
	}

	const certificateFile = environment.WINDOWS_CERTIFICATE_FILE?.trim();
	const certificatePassword = environment.WINDOWS_CERTIFICATE_PASSWORD;
	if (certificateFile && certificatePassword) {
		return {
			mode: "certificate",
			certificateFile,
			certificatePassword,
		};
	}

	return { mode: "none" };
}

export function planWindowsSigning(
	environment: SigningEnvironment = {},
	signFile: (filePath: string) => Promise<void> = signWindowsFile,
): WindowsSigningPlan {
	const signing = resolveWindowsSigning(environment);
	switch (signing.mode) {
		case "azure":
			return {
				packager: { hookFunction: signFile },
				squirrel: { windowsSign: { hookModulePath: windowsSignHookModulePath() } },
				postMakeSign: true,
			};
		case "certificate":
			return {
				packager: {
					certificateFile: signing.certificateFile,
					certificatePassword: signing.certificatePassword,
				},
				squirrel: {
					certificateFile: signing.certificateFile,
					certificatePassword: signing.certificatePassword,
				},
				postMakeSign: false,
			};
		case "none":
			return { postMakeSign: false };
		default: {
			const _exhaustive: never = signing;
			return _exhaustive;
		}
	}
}
