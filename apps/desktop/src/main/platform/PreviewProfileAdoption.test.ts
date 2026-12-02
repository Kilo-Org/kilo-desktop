import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { adoptPreviewProfile, type ProfileFileSystem } from "./PreviewProfileAdoption.js";

const SHARED = "Kilo Desktop";
const PREVIEW = "Kilo Desktop Preview";
const NOW = new Date("2026-12-02T19:45:00.123Z");

let appData: string;

beforeEach(() => {
	appData = mkdtempSync(path.join(tmpdir(), "kilo-profile-"));
});

afterEach(() => {
	rmSync(appData, { recursive: true, force: true });
});

function profile(name: string, marker: string, usedAt: Date): string {
	const directory = path.join(appData, name);
	mkdirSync(directory, { recursive: true });
	writeFileSync(path.join(directory, "marker"), marker);
	const preferences = path.join(directory, "Preferences");
	writeFileSync(preferences, "{}");
	utimesSync(preferences, usedAt, usedAt);
	return directory;
}

function markerIn(name: string): string {
	return readFileSync(path.join(appData, name, "marker"), "utf8");
}

const realFs = (overrides: Partial<ProfileFileSystem> = {}): ProfileFileSystem => ({
	lstat: (target) => {
		try {
			return lstatSync(target);
		} catch {
			return undefined;
		}
	},
	stat: (target) => {
		try {
			return lstatSync(target);
		} catch {
			return undefined;
		}
	},
	readlink: (target) => {
		try {
			return readlinkSync(target);
		} catch {
			return undefined;
		}
	},
	rename: renameSync,
	symlink: (target, linkPath) => symlinkSync(target, linkPath),
	isProcessAlive: () => false,
	hostname: () => "my-host.local",
	...overrides,
});

describe("adoptPreviewProfile", () => {
	it("moves a Preview-only profile into the shared profile and links the old path", () => {
		profile(PREVIEW, "preview", new Date("2026-11-01"));

		expect(adoptPreviewProfile(appData, SHARED, NOW, realFs())).toEqual({ outcome: "adopted" });
		expect(markerIn(SHARED)).toBe("preview");
		expect(markerIn(PREVIEW)).toBe("preview");
		expect(readlinkSync(path.join(appData, PREVIEW))).toBe(SHARED);
	});

	it("replaces an older shared profile and keeps it as a backup", () => {
		profile(SHARED, "stable", new Date("2026-10-01"));
		profile(PREVIEW, "preview", new Date("2026-11-01"));

		const result = adoptPreviewProfile(appData, SHARED, NOW, realFs());

		const backup = path.join(appData, "Kilo Desktop (backup 2026-12-02T19-45-00)");
		expect(result).toEqual({ outcome: "adopted", backup });
		expect(markerIn(SHARED)).toBe("preview");
		expect(readFileSync(path.join(backup, "marker"), "utf8")).toBe("stable");
	});

	it("keeps a shared profile that was used more recently", () => {
		profile(SHARED, "stable", new Date("2026-11-20"));
		profile(PREVIEW, "preview", new Date("2026-11-01"));

		expect(adoptPreviewProfile(appData, SHARED, NOW, realFs())).toEqual({
			outcome: "skipped",
			reason: "shared-profile-newer",
		});
		expect(markerIn(SHARED)).toBe("stable");
		expect(markerIn(PREVIEW)).toBe("preview");
	});

	it("runs only once", () => {
		profile(PREVIEW, "preview", new Date("2026-11-01"));
		adoptPreviewProfile(appData, SHARED, NOW, realFs());

		expect(adoptPreviewProfile(appData, SHARED, NOW, realFs())).toEqual({
			outcome: "skipped",
			reason: "no-preview-profile",
		});
		expect(markerIn(SHARED)).toBe("preview");
	});

	it("leaves a profile alone while a running build holds its lock", () => {
		const preview = profile(PREVIEW, "preview", new Date("2026-11-01"));
		symlinkSync("my-host.local-4242", path.join(preview, "SingletonLock"));

		const result = adoptPreviewProfile(
			appData,
			SHARED,
			NOW,
			realFs({ isProcessAlive: (pid) => pid === 4242 }),
		);

		expect(result).toEqual({ outcome: "skipped", reason: "preview-profile-in-use" });
		expect(lstatSync(preview).isDirectory()).toBe(true);
	});

	it("leaves both profiles alone while a running build holds the shared lock", () => {
		const shared = profile(SHARED, "stable", new Date("2026-10-01"));
		profile(PREVIEW, "preview", new Date("2026-11-01"));
		symlinkSync("my-host.local-4242", path.join(shared, "SingletonLock"));

		const result = adoptPreviewProfile(
			appData,
			SHARED,
			NOW,
			realFs({ isProcessAlive: (pid) => pid === 4242 }),
		);

		expect(result).toEqual({ outcome: "skipped", reason: "shared-profile-in-use" });
		expect(markerIn(SHARED)).toBe("stable");
		expect(markerIn(PREVIEW)).toBe("preview");
	});

	it("ignores a lock from another host even if its pid is alive here", () => {
		const preview = profile(PREVIEW, "preview", new Date("2026-11-01"));
		symlinkSync("other-host-4242", path.join(preview, "SingletonLock"));

		expect(
			adoptPreviewProfile(appData, SHARED, NOW, realFs({ isProcessAlive: () => true })),
		).toEqual({ outcome: "adopted" });
	});

	it("does not overwrite an existing backup with the same timestamp", () => {
		profile(SHARED, "stable", new Date("2026-10-01"));
		profile(PREVIEW, "preview", new Date("2026-11-01"));
		profile("Kilo Desktop (backup 2026-12-02T19-45-00)", "older backup", new Date("2026-09-01"));

		const result = adoptPreviewProfile(appData, SHARED, NOW, realFs());

		const backup = path.join(appData, "Kilo Desktop (backup 2026-12-02T19-45-00 2)");
		expect(result).toEqual({ outcome: "adopted", backup });
		expect(readFileSync(path.join(backup, "marker"), "utf8")).toBe("stable");
		expect(markerIn("Kilo Desktop (backup 2026-12-02T19-45-00)")).toBe("older backup");
	});

	it("restores the shared profile when moving the Preview profile fails", () => {
		profile(SHARED, "stable", new Date("2026-10-01"));
		profile(PREVIEW, "preview", new Date("2026-11-01"));
		const failure = new Error("EBUSY");
		const preview = path.join(appData, PREVIEW);

		const result = adoptPreviewProfile(
			appData,
			SHARED,
			NOW,
			realFs({
				rename: (from, to) => {
					if (from === preview) throw failure;
					renameSync(from, to);
				},
			}),
		);

		expect(result).toEqual({ outcome: "failed", error: failure });
		expect(markerIn(SHARED)).toBe("stable");
		expect(markerIn(PREVIEW)).toBe("preview");
	});

	it("adopts a profile whose lock was left behind by a build that exited", () => {
		const preview = profile(PREVIEW, "preview", new Date("2026-11-01"));
		symlinkSync("my-host.local-4242", path.join(preview, "SingletonLock"));

		expect(adoptPreviewProfile(appData, SHARED, NOW, realFs())).toEqual({ outcome: "adopted" });
	});

	it("restores both profiles when a step fails", () => {
		profile(SHARED, "stable", new Date("2026-10-01"));
		profile(PREVIEW, "preview", new Date("2026-11-01"));
		const failure = new Error("EPERM");

		const result = adoptPreviewProfile(
			appData,
			SHARED,
			NOW,
			realFs({
				symlink: () => {
					throw failure;
				},
			}),
		);

		expect(result).toEqual({ outcome: "failed", error: failure });
		expect(markerIn(SHARED)).toBe("stable");
		expect(markerIn(PREVIEW)).toBe("preview");
		expect(lstatSync(path.join(appData, PREVIEW)).isDirectory()).toBe(true);
	});
});
