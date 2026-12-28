import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {} }));

import { getAppIdentity } from "$config/app-identity.js";

import { configureAppProfile, ElectronApp } from "./ElectronApp.js";

describe("ElectronApp", () => {
	const originalPlatform = process.platform;

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: originalPlatform });
	});

	it("owns identity, metadata, single-instance state, and scoped listeners", () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const listener = vi.fn();
		const electronApp = {
			getAppPath: vi.fn(() => "/application"),
			getPath: vi.fn((name: string) => `/paths/${name}`),
			getVersion: vi.fn(() => "1.2.3"),
			isPackaged: true,
			runningUnderARM64Translation: false,
			requestSingleInstanceLock: vi.fn(() => true),
			setName: vi.fn(),
			setAppUserModelId: vi.fn(),
			on: vi.fn(),
			removeListener: vi.fn(),
			whenReady: vi.fn(async () => undefined),
			quit: vi.fn(),
			exit: vi.fn(),
			relaunch: vi.fn(),
		};
		const adapter = new ElectronApp(electronApp as never);

		expect(adapter.metadata).toMatchObject({
			appPath: "/application",
			appVersion: "1.2.3",
			isPackaged: true,
			runningUnderArm64Translation: false,
		});
		expect(adapter.getPath("userData")).toBe("/paths/userData");
		expect(adapter.requestSingleInstanceLock()).toBe(true);
		const lockPayload = { primaryHandlesNotice: true };
		expect(adapter.requestSingleInstanceLock(lockPayload)).toBe(true);
		expect(electronApp.requestSingleInstanceLock).toHaveBeenLastCalledWith(lockPayload);
		const identity = getAppIdentity("preview");
		adapter.setIdentity(identity);
		expect(electronApp.setName).toHaveBeenCalledWith("Kilo");
		expect(electronApp.setAppUserModelId).toHaveBeenCalledWith(
			process.platform === "win32" ? identity.windowsAppUserModelId : identity.appBundleId,
		);

		const dispose = adapter.on("activate", listener);
		expect(electronApp.on).toHaveBeenCalledWith("activate", listener);
		dispose();
		expect(electronApp.removeListener).toHaveBeenCalledWith("activate", listener);
	});

	it("exposes lifecycle helpers and Windows app user model id", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const electronApp = {
			getAppPath: vi.fn(() => "/application"),
			getVersion: vi.fn(() => "1.2.3"),
			isPackaged: false,
			runningUnderARM64Translation: true,
			setName: vi.fn(),
			setAppUserModelId: vi.fn(),
			whenReady: vi.fn(async () => undefined),
			quit: vi.fn(),
			exit: vi.fn(),
			relaunch: vi.fn(),
		};
		const adapter = new ElectronApp(electronApp as never);

		expect(adapter.metadata.runningUnderArm64Translation).toBe(true);
		await expect(adapter.whenReady()).resolves.toBeUndefined();
		expect(electronApp.whenReady).toHaveBeenCalledOnce();

		const identity = getAppIdentity("preview");
		adapter.setIdentity(identity);
		expect(electronApp.setName).toHaveBeenCalledWith(identity.productName);
		expect(electronApp.setAppUserModelId).toHaveBeenCalledWith(identity.windowsAppUserModelId);

		adapter.quit();
		adapter.exit(2);
		adapter.relaunch({ execPath: "/bin/app" });
		expect(electronApp.quit).toHaveBeenCalledOnce();
		expect(electronApp.exit).toHaveBeenCalledWith(2);
		expect(electronApp.relaunch).toHaveBeenCalledWith({ execPath: "/bin/app" });

		adapter.relaunch();
		expect(electronApp.relaunch).toHaveBeenLastCalledWith({});
	});

	it("registers the packaged app as the OS protocol client", () => {
		const electronApp = {
			setAsDefaultProtocolClient: vi.fn(() => true),
		};
		const adapter = new ElectronApp(electronApp as never);

		expect(adapter.setAsDefaultProtocolClient("kilo-desktop", [], "/bin/kilo", false)).toBe(true);
		expect(electronApp.setAsDefaultProtocolClient).toHaveBeenCalledWith("kilo-desktop");
	});

	it("points unpackaged protocol registration at the electron script", () => {
		const electronApp = {
			setAsDefaultProtocolClient: vi.fn(() => true),
		};
		const adapter = new ElectronApp(electronApp as never);

		expect(
			adapter.setAsDefaultProtocolClient(
				"kilo-desktop-dev",
				["electron", "apps/desktop/.vite/build/main.js"],
				"/bin/electron",
				true,
			),
		).toBe(true);
		expect(electronApp.setAsDefaultProtocolClient).toHaveBeenCalledWith(
			"kilo-desktop-dev",
			"/bin/electron",
			[path.resolve("apps/desktop/.vite/build/main.js")],
		);
	});

	it("isolates unpackaged development data before startup", () => {
		const makeDirectory = vi.fn();
		const electronApp = {
			isPackaged: false,
			getPath: vi.fn(() => "/profiles"),
			setName: vi.fn(),
			setPath: vi.fn(),
		};

		configureAppProfile(electronApp as never, makeDirectory, "development");

		const userData = path.join("/profiles", "Kilo Desktop Dev");
		expect(electronApp.setName).toHaveBeenCalledWith("Kilo Dev");
		expect(makeDirectory).toHaveBeenCalledWith(userData);
		expect(electronApp.setPath).toHaveBeenCalledWith("userData", userData);
	});

	it.each([
		["preview", "Kilo", "Kilo Desktop"],
		["stable", "Kilo", "Kilo Desktop"],
	] as const)("configures the %s packaged data path", (environment, productName, userDataName) => {
		const makeDirectory = vi.fn();
		const electronApp = {
			isPackaged: true,
			getPath: vi.fn(() => "/profiles"),
			setName: vi.fn(),
			setPath: vi.fn(),
		};

		configureAppProfile(electronApp as never, makeDirectory, environment);

		const userData = path.join("/profiles", userDataName);
		expect(electronApp.setName).toHaveBeenCalledWith(productName);
		expect(makeDirectory).toHaveBeenCalledWith(userData);
		expect(electronApp.setPath).toHaveBeenCalledWith("userData", userData);
	});

	it.each([
		["preview", 1],
		["stable", 0],
		["development", 0],
	] as const)("adopts the Preview profile only on %s builds", (environment, calls) => {
		const adopt = vi.fn(() => ({ outcome: "adopted" }) as const);
		const electronApp = {
			isPackaged: true,
			getPath: vi.fn(() => "/profiles"),
			setName: vi.fn(),
			setPath: vi.fn(),
		};

		configureAppProfile(electronApp as never, vi.fn(), environment, ["kilo-desktop"], adopt);

		expect(adopt).toHaveBeenCalledTimes(calls);
		if (calls) expect(adopt).toHaveBeenCalledWith("/profiles", "Kilo Desktop");
	});

	it.each([
		["failed", { outcome: "failed", error: new Error("EBUSY") }, "Kilo Desktop Preview"],
		[
			"skipped while the Preview profile is in use",
			{ outcome: "skipped", reason: "preview-profile-in-use" },
			"Kilo Desktop Preview",
		],
		[
			"skipped while the shared profile is newer",
			{ outcome: "skipped", reason: "shared-profile-newer" },
			"Kilo Desktop",
		],
	] as const)(
		"runs on the right profile when the adoption is %s",
		(_label, adoption, userDataName) => {
			// A fresh shared profile would look newer on the next launch and block the retry.
			const makeDirectory = vi.fn();
			const electronApp = {
				isPackaged: true,
				getPath: vi.fn(() => "/profiles"),
				setName: vi.fn(),
				setPath: vi.fn(),
			};

			configureAppProfile(
				electronApp as never,
				makeDirectory,
				"preview",
				["kilo-desktop"],
				() => adoption,
			);

			const userData = path.join("/profiles", userDataName);
			expect(makeDirectory).toHaveBeenCalledWith(userData);
			expect(electronApp.setPath).toHaveBeenCalledWith("userData", userData);
		},
	);

	it("preserves an explicit user-data directory", () => {
		const makeDirectory = vi.fn();
		const electronApp = {
			isPackaged: true,
			getPath: vi.fn(() => "/profiles"),
			setName: vi.fn(),
			setPath: vi.fn(),
		};

		configureAppProfile(electronApp as never, makeDirectory, "preview", [
			"kilo-desktop",
			"--user-data-dir=/tmp/e2e-profile",
		]);

		expect(electronApp.setName).toHaveBeenCalledWith("Kilo");
		expect(electronApp.getPath).not.toHaveBeenCalled();
		expect(makeDirectory).not.toHaveBeenCalled();
		expect(electronApp.setPath).not.toHaveBeenCalled();
	});
});
