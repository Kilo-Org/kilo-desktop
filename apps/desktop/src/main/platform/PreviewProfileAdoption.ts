/**
 * One-time adoption of the Preview-only profile into the shared profile.
 *
 * Builds before Preview and Stable shared a profile kept Preview's data in
 * `Kilo Desktop Preview`. A Preview build adopts that folder as the shared
 * `Kilo Desktop` profile when it was the profile used last, so a Preview user
 * keeps workspaces and settings across the update. Nothing is merged: the
 * whole folder wins, and a shared profile it replaces is renamed to a backup,
 * never deleted.
 *
 * The adoption leaves a link at the old path, which also marks it as done:
 * only a real `Kilo Desktop Preview` directory is adopted. The link keeps
 * absolute paths saved inside the old folder working. A failed step rolls the
 * renames back, so the next launch retries from the same state. It runs
 * before Electron takes the single-instance lock, so it skips a Preview
 * profile whose lock is still held by a running pre-update build.
 */
import { lstatSync, readlinkSync, renameSync, statSync, symlinkSync, type Stats } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";

import { checkDataFolder } from "./dataVersion.js";

export const PREVIEW_PROFILE_NAME = "Kilo Desktop Preview";

export type PreviewProfileAdoption =
	| { readonly outcome: "skipped"; readonly reason: SkipReason }
	| { readonly outcome: "adopted"; readonly backup?: string }
	| { readonly outcome: "failed"; readonly error: unknown };

type SkipReason =
	| "no-preview-profile"
	| "preview-profile-in-use"
	| "shared-profile-in-use"
	| "shared-profile-newer"
	| "shared-data-newer";

export interface ProfileFileSystem {
	lstat(target: string): Stats | undefined;
	stat(target: string): Stats | undefined;
	readlink(target: string): string | undefined;
	rename(oldPath: string, newPath: string): void;
	symlink(target: string, linkPath: string): void;
	isProcessAlive(pid: number): boolean;
	hostname(): string;
}

export function adoptPreviewProfile(
	appDataDirectory: string,
	sharedName: string,
	now: Date = new Date(),
	fs: ProfileFileSystem = nodeProfileFileSystem,
): PreviewProfileAdoption {
	const preview = path.join(appDataDirectory, PREVIEW_PROFILE_NAME);
	const shared = path.join(appDataDirectory, sharedName);

	if (!fs.lstat(preview)?.isDirectory()) return skipped("no-preview-profile");
	if (isProfileLocked(preview, fs)) return skipped("preview-profile-in-use");

	const sharedExists = fs.lstat(shared) !== undefined;
	// A running post-share build keeps writing into an open folder even after
	// it is renamed on macOS and Linux, so its data would land in the backup.
	if (sharedExists && isProfileLocked(shared, fs)) return skipped("shared-profile-in-use");
	// Data from a higher data version is left where it is, so the data version
	// check refuses it instead of this build starting on the older Preview data.
	if (sharedExists && checkDataFolder(shared).kind === "newer") {
		return skipped("shared-data-newer");
	}
	if (sharedExists && lastUsed(shared, fs) > lastUsed(preview, fs)) {
		return skipped("shared-profile-newer");
	}

	const backup = sharedExists ? freeBackupPath(shared, now, fs) : undefined;
	let backedUp = false;
	let moved = false;
	try {
		if (backup) {
			fs.rename(shared, backup);
			backedUp = true;
		}
		fs.rename(preview, shared);
		moved = true;
		fs.symlink(sharedName, preview);
		return backup ? { outcome: "adopted", backup } : { outcome: "adopted" };
	} catch (error) {
		rollBack(() => moved && fs.rename(shared, preview));
		rollBack(() => backedUp && backup && fs.rename(backup, shared));
		return { outcome: "failed", error };
	}
}

function skipped(reason: SkipReason): PreviewProfileAdoption {
	return { outcome: "skipped", reason };
}

function rollBack(step: () => unknown): void {
	try {
		step();
	} catch {
		// Best effort: the outcome already reports the original failure.
	}
}

// Chromium's per-profile lock on macOS and Linux is a symlink to
// `<hostname>-<pid>`. Like Chromium, a lock from another host is not trusted
// as live: its pid may belong to an unrelated local process. On Windows the
// lock is an open file handle, which makes the rename fail and roll back.
function isProfileLocked(profile: string, fs: ProfileFileSystem): boolean {
	const owner = fs.readlink(path.join(profile, "SingletonLock"));
	if (!owner) return false;
	const separator = owner.lastIndexOf("-");
	if (owner.slice(0, separator) !== fs.hostname()) return false;
	const pid = Number(owner.slice(separator + 1));
	return Number.isInteger(pid) && pid > 0 && fs.isProcessAlive(pid);
}

// No single file is rewritten on every use: Chromium can leave `Preferences`
// untouched for months, so the newest of these decides. Chromium writes
// `Local State` on every run, including in builds from before the shared
// profile; `preferences.json` is Desktop's own, written on a track switch. A
// profile with none of them was never really used; the folder's own mtime
// changes on unrelated writes.
const USAGE_FILES = ["Local State", "Preferences", "preferences.json"];

function lastUsed(profile: string, fs: ProfileFileSystem): number {
	return Math.max(0, ...USAGE_FILES.map((file) => fs.stat(path.join(profile, file))?.mtimeMs ?? 0));
}

function freeBackupPath(shared: string, now: Date, fs: ProfileFileSystem): string {
	const base = `${shared} (backup ${backupStamp(now)}`;
	let candidate = `${base})`;
	for (let n = 2; fs.lstat(candidate); n++) candidate = `${base} ${n})`;
	return candidate;
}

function backupStamp(now: Date): string {
	return now
		.toISOString()
		.replace(/\.\d+Z$/, "")
		.replaceAll(":", "-");
}

function orUndefined<T>(read: () => T): T | undefined {
	try {
		return read();
	} catch {
		return undefined;
	}
}

const nodeProfileFileSystem: ProfileFileSystem = {
	lstat: (target) => orUndefined(() => lstatSync(target)),
	stat: (target) => orUndefined(() => statSync(target)),
	readlink: (target) => orUndefined(() => readlinkSync(target)),
	rename: renameSync,
	// Windows needs a junction: symlinks there require elevation or developer mode.
	symlink: (target, linkPath) =>
		symlinkSync(
			process.platform === "win32" ? path.resolve(path.dirname(linkPath), target) : target,
			linkPath,
			"junction",
		),
	hostname,
	isProcessAlive: (pid) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "EPERM";
		}
	},
};
