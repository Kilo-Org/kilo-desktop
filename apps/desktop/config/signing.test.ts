import { execFile as execFileCallback } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import {
	isBundledMacKiloCli,
	planWindowsSigning,
	resolveOsxNotarize,
	resolveOsxSign,
	resolveWindowsSigning,
	windowsSignHookModulePath,
} from "./signing.js";

const execFile = promisify(execFileCallback);

describe("signing strategy resolution", () => {
	it("resolves macOS sign and notarize from environment", () => {
		expect(resolveOsxSign({})).toBeUndefined();
		expect(
			resolveOsxSign({ APPLE_SIGNING_IDENTITY: " Developer ID Application: Example " }),
		).toEqual({
			identity: "Developer ID Application: Example",
			ignore: isBundledMacKiloCli,
		});

		expect(
			resolveOsxNotarize({
				APPLE_API_KEY: "/tmp/key.p8",
				APPLE_API_KEY_ID: "KEYID",
				APPLE_API_ISSUER: "issuer-uuid",
			}),
		).toEqual({
			appleApiKey: "/tmp/key.p8",
			appleApiKeyId: "KEYID",
			appleApiIssuer: "issuer-uuid",
		});

		expect(
			resolveOsxNotarize({
				APPLE_ID: "dev@example.com",
				APPLE_APP_SPECIFIC_PASSWORD: "app-password",
				APPLE_TEAM_ID: "TEAMID",
			}),
		).toEqual({
			appleId: "dev@example.com",
			appleIdPassword: "app-password",
			teamId: "TEAMID",
		});

		expect(resolveOsxNotarize({})).toBeUndefined();
		expect(
			resolveOsxNotarize({
				APPLE_API_KEY: "/tmp/key.p8",
				APPLE_API_KEY_ID: "KEYID",
			}),
		).toBeUndefined();
		expect(
			resolveOsxNotarize({
				APPLE_ID: "dev@example.com",
				APPLE_APP_SPECIFIC_PASSWORD: "app-password",
			}),
		).toBeUndefined();
	});

	it("prefers Azure Windows signing over a local certificate", () => {
		expect(
			resolveWindowsSigning({
				AZURE_KEY_VAULT_URI: "https://example.vault.azure.net/",
				AZURE_CERT_NAME: "codesign",
				WINDOWS_CERTIFICATE_FILE: "certificate.pfx",
				WINDOWS_CERTIFICATE_PASSWORD: "secret",
			}),
		).toEqual({ mode: "azure" });
	});

	it("requires certificate file and password for certificate mode", () => {
		expect(
			resolveWindowsSigning({
				WINDOWS_CERTIFICATE_FILE: "certificate.pfx",
			}),
		).toEqual({ mode: "none" });
		expect(
			resolveWindowsSigning({
				WINDOWS_CERTIFICATE_FILE: "certificate.pfx",
				WINDOWS_CERTIFICATE_PASSWORD: "secret",
			}),
		).toEqual({
			mode: "certificate",
			certificateFile: "certificate.pfx",
			certificatePassword: "secret",
		});
	});

	it("plans packager, squirrel, and postMake behavior from one strategy", () => {
		const signFile = vi.fn(async () => undefined);

		expect(
			planWindowsSigning(
				{
					AZURE_KEY_VAULT_URI: "https://example.vault.azure.net/",
					AZURE_CERT_NAME: "codesign",
				},
				signFile,
			),
		).toEqual({
			packager: { hookFunction: signFile },
			squirrel: { windowsSign: { hookModulePath: windowsSignHookModulePath() } },
			postMakeSign: true,
		});

		expect(
			planWindowsSigning(
				{
					WINDOWS_CERTIFICATE_FILE: "certificate.pfx",
					WINDOWS_CERTIFICATE_PASSWORD: "secret",
				},
				signFile,
			),
		).toEqual({
			packager: {
				certificateFile: "certificate.pfx",
				certificatePassword: "secret",
			},
			squirrel: {
				certificateFile: "certificate.pfx",
				certificatePassword: "secret",
			},
			postMakeSign: false,
		});

		expect(planWindowsSigning({}, signFile)).toEqual({ postMakeSign: false });
	});

	it("ignores only the bundled macOS Kilo CLI executable during osxSign", () => {
		expect(isBundledMacKiloCli("/tmp/Kilo.app/Contents/Resources/kilo/darwin-arm64/bin/kilo")).toBe(
			true,
		);
		expect(
			isBundledMacKiloCli("/tmp/Kilo Preview.app/Contents/Resources/kilo/darwin-x64/bin/kilo"),
		).toBe(true);
		expect(isBundledMacKiloCli("/tmp/Kilo.app/Contents/MacOS/Kilo")).toBe(false);
		expect(
			isBundledMacKiloCli("/tmp/Kilo.app/Contents/Resources/kilo/darwin-arm64/manifest.json"),
		).toBe(false);
		expect(isBundledMacKiloCli("/tmp/Kilo.app/Contents/Resources/runtimed/bin/runtimed")).toBe(
			false,
		);
		expect(isBundledMacKiloCli("/tmp/Kilo.app/Contents/Resources/kilo/linux-arm64/bin/kilo")).toBe(
			false,
		);
	});

	// electron-winstaller's fake signtool.exe imports the hook with plain `node`, not tsx.
	it("exposes a Squirrel sign hook module that plain node can load", async () => {
		const script = `const hook = await import(${JSON.stringify(pathToFileURL(windowsSignHookModulePath()).href)}); process.stdout.write(typeof hook.default);`;
		const { stdout } = await execFile(process.execPath, ["--input-type=module", "-e", script]);
		expect(stdout).toBe("function");
	});
});
