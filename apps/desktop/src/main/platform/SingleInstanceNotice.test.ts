import {
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	buildSingleInstancePayload,
	clearRunningInstance,
	parseSecondInstance,
	readLiveRunningInstance,
	RUNNING_INSTANCE_FILE,
	shouldNotifyExitingSecondInstance,
	shouldNotifyPrimaryOnSecondInstance,
	singleInstancePrompt,
	writeRunningInstance,
	type InstanceDescriptor,
	type SingleInstanceFs,
} from "./SingleInstanceNotice.js";

const PREVIEW_INSTANCE: InstanceDescriptor = {
	execPath: "/Applications/Kilo Preview.app/Contents/MacOS/Kilo",
	version: "1.0.4-preview-261219-09043",
	track: "preview",
};

const STABLE_INSTANCE: InstanceDescriptor = {
	execPath: "/Applications/Kilo.app/Contents/MacOS/Kilo",
	version: "1.0.2",
	track: "stable",
};

let userData: string;

beforeEach(() => {
	userData = mkdtempSync(path.join(tmpdir(), "kilo-single-instance-"));
});

afterEach(() => {
	rmSync(userData, { recursive: true, force: true });
});

function testFs(overrides: Partial<SingleInstanceFs> = {}): SingleInstanceFs {
	return {
		readFile: (target) => {
			try {
				return readFileSync(target, "utf8");
			} catch {
				return undefined;
			}
		},
		writeFile: (target, content) => {
			writeFileSync(target, content, "utf8");
		},
		removeFile: (target) => {
			try {
				unlinkSync(target);
			} catch {
				// Ignore missing files.
			}
		},
		readlink: (target) => {
			try {
				return readlinkSync(target);
			} catch {
				return undefined;
			}
		},
		hostname: () => "Fabios-MacBook-Pro.local",
		isProcessAlive: () => true,
		...overrides,
	};
}

describe("running instance metadata", () => {
	it("writes, reads, and clears the active instance record for its owning pid", () => {
		const fs = testFs();
		writeRunningInstance(userData, { ...PREVIEW_INSTANCE, pid: 73670 }, fs);

		expect(readLiveRunningInstance(userData, 81221, fs)).toEqual({
			...PREVIEW_INSTANCE,
			pid: 73670,
		});

		// A different process does not clear another instance's record.
		clearRunningInstance(userData, 81221, fs);
		expect(readLiveRunningInstance(userData, 81221, fs)).toEqual({
			...PREVIEW_INSTANCE,
			pid: 73670,
		});

		clearRunningInstance(userData, 73670, fs);
		expect(readLiveRunningInstance(userData, 81221, fs)).toBeUndefined();
	});

	it("returns undefined when the recorded pid is not alive or belongs to self", () => {
		const fs = testFs({ isProcessAlive: () => false });
		writeRunningInstance(userData, { ...PREVIEW_INSTANCE, pid: 73670 }, fs);

		expect(readLiveRunningInstance(userData, 81221, fs)).toBeUndefined();
		expect(readLiveRunningInstance(userData, 73670, testFs())).toBeUndefined();
	});

	it("returns undefined when SingletonLock belongs to a different pid (e.g. an older build)", () => {
		const fs = testFs();
		writeRunningInstance(userData, { ...PREVIEW_INSTANCE, pid: 73670 }, fs);
		symlinkSync("Fabios-MacBook-Pro.local-69896", path.join(userData, "SingletonLock"));

		expect(readLiveRunningInstance(userData, 81221, fs)).toBeUndefined();
	});

	it("returns the record when SingletonLock matches the recorded pid", () => {
		const fs = testFs();
		writeRunningInstance(userData, { ...PREVIEW_INSTANCE, pid: 73670 }, fs);
		symlinkSync("Fabios-MacBook-Pro.local-73670", path.join(userData, "SingletonLock"));

		expect(readLiveRunningInstance(userData, 81221, fs)).toEqual({
			...PREVIEW_INSTANCE,
			pid: 73670,
		});
	});

	it("ignores malformed or unreadable instance metadata and swallows write/remove errors", () => {
		writeFileSync(path.join(userData, RUNNING_INSTANCE_FILE), "{bad json", "utf8");
		expect(readLiveRunningInstance(userData, 81221, testFs())).toBeUndefined();

		const failingFs = testFs({
			writeFile: () => {
				throw new Error("EACCES");
			},
			removeFile: () => {
				throw new Error("EACCES");
			},
		});
		expect(() =>
			writeRunningInstance(userData, { ...PREVIEW_INSTANCE, pid: 73670 }, failingFs),
		).not.toThrow();
		expect(() => clearRunningInstance(userData, 73670, failingFs)).not.toThrow();
	});
});

describe("second-instance decision logic", () => {
	it("builds a payload indicating whether a live primary will handle the notice", () => {
		expect(
			buildSingleInstancePayload(STABLE_INSTANCE, { ...PREVIEW_INSTANCE, pid: 73670 }),
		).toEqual({
			kiloInstance: STABLE_INSTANCE,
			primaryHandlesNotice: true,
		});
		expect(buildSingleInstancePayload(STABLE_INSTANCE, undefined)).toEqual({
			kiloInstance: STABLE_INSTANCE,
			primaryHandlesNotice: false,
		});
	});

	it("parses additionalData when valid and falls back to argv[0] for older builds", () => {
		expect(
			parseSecondInstance(["/Applications/Kilo.app/Contents/MacOS/Kilo"], {
				kiloInstance: STABLE_INSTANCE,
				primaryHandlesNotice: true,
			}),
		).toEqual({
			execPath: STABLE_INSTANCE.execPath,
			descriptor: STABLE_INSTANCE,
			primaryHandlesNotice: true,
		});

		expect(parseSecondInstance(["/Applications/Kilo.app/Contents/MacOS/Kilo"], undefined)).toEqual({
			execPath: "/Applications/Kilo.app/Contents/MacOS/Kilo",
		});

		expect(parseSecondInstance([], { kiloInstance: { execPath: 123 } })).toEqual({});
	});

	it("notifies on the primary when a different bundle launches, including older builds without additionalData", () => {
		const fromOldStable = parseSecondInstance(
			["/Applications/Kilo.app/Contents/MacOS/Kilo"],
			undefined,
		);
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "darwin",
				own: PREVIEW_INSTANCE,
				incoming: fromOldStable,
				hasProtocolUrl: false,
			}),
		).toBe(true);

		const fromNewStable = parseSecondInstance(
			[STABLE_INSTANCE.execPath],
			buildSingleInstancePayload(STABLE_INSTANCE, { ...PREVIEW_INSTANCE, pid: 73670 }),
		);
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "darwin",
				own: PREVIEW_INSTANCE,
				incoming: fromNewStable,
				hasProtocolUrl: false,
			}),
		).toBe(true);
	});

	it("never notifies on protocol URL launches or when the second instance owns the dialog", () => {
		const incoming = parseSecondInstance(
			[STABLE_INSTANCE.execPath, "kilo-desktop://auth/callback"],
			{ kiloInstance: STABLE_INSTANCE, primaryHandlesNotice: true },
		);
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "darwin",
				own: PREVIEW_INSTANCE,
				incoming,
				hasProtocolUrl: true,
			}),
		).toBe(false);

		const handledBySecond = parseSecondInstance(
			[STABLE_INSTANCE.execPath],
			buildSingleInstancePayload(STABLE_INSTANCE, undefined),
		);
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "darwin",
				own: PREVIEW_INSTANCE,
				incoming: handledBySecond,
				hasProtocolUrl: false,
			}),
		).toBe(false);
	});

	it("stays silent on Windows and Linux when the same executable is relaunched, but notifies for different installs or macOS", () => {
		const winOwn: InstanceDescriptor = {
			execPath: "C:\\Users\\fabio\\AppData\\Local\\KiloDesktop\\app-1.0.3\\kilo-desktop.exe",
			version: "1.0.3",
			track: "stable",
		};
		const winSameDifferentCase = parseSecondInstance(
			["c:\\users\\fabio\\appdata\\local\\kilodesktop\\app-1.0.3\\kilo-desktop.exe"],
			{
				kiloInstance: {
					...winOwn,
					execPath: "c:\\users\\fabio\\appdata\\local\\kilodesktop\\app-1.0.3\\kilo-desktop.exe",
				},
				primaryHandlesNotice: true,
			},
		);
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "win32",
				own: winOwn,
				incoming: winSameDifferentCase,
				hasProtocolUrl: false,
			}),
		).toBe(false);

		const winDifferent = parseSecondInstance(
			["C:\\Users\\fabio\\AppData\\Local\\KiloDesktopPreview\\kilo-desktop.exe"],
			undefined,
		);
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "win32",
				own: winOwn,
				incoming: winDifferent,
				hasProtocolUrl: false,
			}),
		).toBe(true);

		const linuxOwn: InstanceDescriptor = {
			execPath: "/usr/lib/kilo-desktop/kilo-desktop",
			version: "1.0.3",
			track: "stable",
		};
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "linux",
				own: linuxOwn,
				incoming: parseSecondInstance(["/usr/lib/kilo-desktop/kilo-desktop"], undefined),
				hasProtocolUrl: false,
			}),
		).toBe(false);
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "linux",
				own: linuxOwn,
				incoming: parseSecondInstance([], undefined),
				hasProtocolUrl: false,
			}),
		).toBe(false);

		// On macOS, clicking Dock/Finder never triggers second-instance for the same bundle;
		// only an explicit second launch (e.g. `open -n`) reaches here.
		expect(
			shouldNotifyPrimaryOnSecondInstance({
				platform: "darwin",
				own: PREVIEW_INSTANCE,
				incoming: parseSecondInstance([PREVIEW_INSTANCE.execPath], undefined),
				hasProtocolUrl: false,
			}),
		).toBe(true);
	});

	it("notifies on the exiting second instance only when no live primary handles it and there is no protocol URL", () => {
		expect(
			shouldNotifyExitingSecondInstance({
				hasProtocolUrl: false,
				livePrimary: undefined,
			}),
		).toBe(true);
		expect(
			shouldNotifyExitingSecondInstance({
				hasProtocolUrl: false,
				livePrimary: { ...PREVIEW_INSTANCE, pid: 73670 },
			}),
		).toBe(false);
		expect(
			shouldNotifyExitingSecondInstance({
				hasProtocolUrl: true,
				livePrimary: undefined,
			}),
		).toBe(false);
	});
});

describe("singleInstancePrompt", () => {
	it("names both macOS app bundles when an older second bundle is launched", () => {
		expect(
			singleInstancePrompt({
				role: "primary",
				running: PREVIEW_INSTANCE,
				attempted: { execPath: "/Applications/Kilo.app/Contents/MacOS/Kilo" },
			}),
		).toEqual({
			message: "Only one Kilo Desktop can run at a time",
			detail:
				"Kilo Preview.app (1.0.4-preview-261219-09043) is already running. Quit it first to open Kilo.app.",
		});
	});

	it("names track and version for non-macOS installs with full descriptors", () => {
		expect(
			singleInstancePrompt({
				role: "primary",
				running: {
					execPath: "C:\\Users\\fabio\\AppData\\Local\\KiloDesktopPreview\\kilo-desktop.exe",
					version: "1.0.4-preview-261219-09043",
					track: "preview",
				},
				attempted: {
					execPath: "C:\\Users\\fabio\\AppData\\Local\\KiloDesktop\\kilo-desktop.exe",
					descriptor: {
						execPath: "C:\\Users\\fabio\\AppData\\Local\\KiloDesktop\\kilo-desktop.exe",
						version: "1.0.3",
						track: "stable",
					},
				},
			}),
		).toEqual({
			message: "Only one Kilo Desktop can run at a time",
			detail:
				"Kilo Desktop Preview (1.0.4-preview-261219-09043) is already running. Quit it first to open Kilo Desktop (1.0.3).",
		});
	});

	it("explains that the same instance is already running when relaunched directly", () => {
		expect(
			singleInstancePrompt({
				role: "primary",
				running: PREVIEW_INSTANCE,
				attempted: {
					execPath: PREVIEW_INSTANCE.execPath,
					descriptor: PREVIEW_INSTANCE,
				},
			}),
		).toEqual({
			message: "Only one Kilo Desktop can run at a time",
			detail:
				"Kilo Preview.app (1.0.4-preview-261219-09043) is already running. Quit this window first to start another instance.",
		});
	});

	it("formats the fallback prompt when the exiting second instance owns the dialog", () => {
		expect(
			singleInstancePrompt({
				role: "secondary",
				attempted: STABLE_INSTANCE,
			}),
		).toEqual({
			message: "Only one Kilo Desktop can run at a time",
			detail:
				"Another instance of Kilo Desktop is already running. Quit it first to open Kilo.app (1.0.2).",
		});
	});

	it("strips control characters from bundle names before placing them in the dialog", () => {
		const prompt = singleInstancePrompt({
			role: "primary",
			running: PREVIEW_INSTANCE,
			attempted: { execPath: "/tmp/Kilo\nInjected.app/Contents/MacOS/Kilo" },
		});
		expect(prompt.detail).not.toContain("\n");
		expect(prompt.detail).toContain("Kilo Injected.app");
	});
});
