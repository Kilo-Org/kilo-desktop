/**
 * Coordinates the user-facing notice when a second Kilo Desktop process exits
 * because another instance already holds Electron's single-instance lock.
 *
 * Preview and Stable share one `userData` profile, so opening a second bundle
 * (for example, `Kilo.app` while `Kilo Preview.app` is running) loses the lock
 * immediately. Normal deep-link launches (`kilo-desktop://...`) and same-binary
 * shortcut clicks on Windows/Linux must stay silent and only focus the window.
 *
 * Ownership of the modal avoids duplicate dialogs across mixed versions:
 * - When the running instance wrote `<userData>/running-instance.json` with a
 *   live PID matching `SingletonLock` (when present), the running instance owns
 *   the modal and shows it on its already-visible window while the second
 *   instance quits immediately.
 * - When the running instance is an older build without this record, the
 *   exiting second instance shows the modal itself before quitting.
 * - When an older second instance launches against a newer running instance
 *   (no `additionalData`), the running instance detects the different binary
 *   from `argv[0]` and shows the modal.
 */
import { readFileSync, readlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";

import { z } from "zod";

import type { AppEnvironment } from "$config/app-identity.js";

export const RUNNING_INSTANCE_FILE = "running-instance.json";

const appEnvironmentSchema = z.enum(["development", "preview", "stable"]);

const instanceDescriptorSchema = z.object({
	execPath: z.string().min(1),
	version: z.string().min(1),
	track: appEnvironmentSchema,
});

const runningInstanceRecordSchema = instanceDescriptorSchema.extend({
	pid: z.number().int().positive(),
});

const singleInstancePayloadSchema = z.object({
	kiloInstance: instanceDescriptorSchema,
	primaryHandlesNotice: z.boolean(),
});

export interface InstanceDescriptor {
	readonly execPath: string;
	readonly version: string;
	readonly track: AppEnvironment;
}

export interface RunningInstanceRecord extends InstanceDescriptor {
	readonly pid: number;
}

export type SingleInstancePayload = {
	readonly kiloInstance: InstanceDescriptor;
	readonly primaryHandlesNotice: boolean;
};

export interface ParsedSecondInstance {
	readonly execPath?: string;
	readonly descriptor?: InstanceDescriptor;
	readonly primaryHandlesNotice?: boolean;
}

export interface SingleInstanceFs {
	readFile(target: string): string | undefined;
	writeFile(target: string, content: string): void;
	removeFile(target: string): void;
	readlink(target: string): string | undefined;
	hostname(): string;
	isProcessAlive(pid: number): boolean;
}

function parseRunningInstanceRecord(raw: string | undefined): RunningInstanceRecord | undefined {
	if (!raw) return undefined;
	try {
		const parsed = runningInstanceRecordSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

function readSingletonLockPid(userDataDir: string, fs: SingleInstanceFs): number | undefined {
	const owner = fs.readlink(path.join(userDataDir, "SingletonLock"));
	if (!owner) return undefined;
	const separator = owner.lastIndexOf("-");
	if (separator <= 0 || owner.slice(0, separator) !== fs.hostname()) return undefined;
	const pid = Number(owner.slice(separator + 1));
	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

export function readLiveRunningInstance(
	userDataDir: string,
	selfPid: number,
	fs: SingleInstanceFs = nodeSingleInstanceFs,
): RunningInstanceRecord | undefined {
	const record = parseRunningInstanceRecord(
		fs.readFile(path.join(userDataDir, RUNNING_INSTANCE_FILE)),
	);
	if (!record || record.pid === selfPid) return undefined;
	if (!fs.isProcessAlive(record.pid)) return undefined;
	const lockPid = readSingletonLockPid(userDataDir, fs);
	if (lockPid !== undefined && lockPid !== record.pid) return undefined;
	return record;
}

export function writeRunningInstance(
	userDataDir: string,
	record: RunningInstanceRecord,
	fs: SingleInstanceFs = nodeSingleInstanceFs,
): void {
	try {
		fs.writeFile(
			path.join(userDataDir, RUNNING_INSTANCE_FILE),
			`${JSON.stringify(record, null, "\t")}\n`,
		);
	} catch {
		// Best effort: failing to write advisory metadata must never prevent boot.
	}
}

export function clearRunningInstance(
	userDataDir: string,
	selfPid: number,
	fs: SingleInstanceFs = nodeSingleInstanceFs,
): void {
	const file = path.join(userDataDir, RUNNING_INSTANCE_FILE);
	const record = parseRunningInstanceRecord(fs.readFile(file));
	if (record && record.pid !== selfPid) return;
	try {
		fs.removeFile(file);
	} catch {
		// Best effort during shutdown.
	}
}

export function buildSingleInstancePayload(
	self: InstanceDescriptor,
	livePrimary: RunningInstanceRecord | undefined,
): SingleInstancePayload {
	return {
		kiloInstance: self,
		primaryHandlesNotice: livePrimary !== undefined,
	};
}

export function parseSecondInstance(
	argv: readonly string[],
	additionalData: unknown,
): ParsedSecondInstance {
	const parsed = singleInstancePayloadSchema.safeParse(additionalData);
	if (parsed.success) {
		return {
			execPath: parsed.data.kiloInstance.execPath,
			descriptor: parsed.data.kiloInstance,
			primaryHandlesNotice: parsed.data.primaryHandlesNotice,
		};
	}
	const candidateExec = argv[0]?.trim();
	return candidateExec ? { execPath: candidateExec } : {};
}

function normalizeExecPath(execPath: string, platform: NodeJS.Platform): string {
	return platform === "win32"
		? path.win32.normalize(execPath).toLowerCase()
		: path.posix.normalize(execPath);
}

function sameExecutable(a: string, b: string, platform: NodeJS.Platform): boolean {
	return normalizeExecPath(a, platform) === normalizeExecPath(b, platform);
}

export function shouldNotifyPrimaryOnSecondInstance(input: {
	readonly platform: NodeJS.Platform;
	readonly own: InstanceDescriptor;
	readonly incoming: ParsedSecondInstance;
	readonly hasProtocolUrl: boolean;
}): boolean {
	if (input.hasProtocolUrl) return false;
	if (input.incoming.primaryHandlesNotice === false) return false;
	if (input.platform === "darwin") return true;
	const incomingExec = input.incoming.execPath;
	if (!incomingExec) return false;
	if (!sameExecutable(input.own.execPath, incomingExec, input.platform)) return true;
	const descriptor = input.incoming.descriptor;
	return (
		descriptor !== undefined &&
		(descriptor.track !== input.own.track || descriptor.version !== input.own.version)
	);
}

export function shouldNotifyExitingSecondInstance(input: {
	readonly hasProtocolUrl: boolean;
	readonly livePrimary: RunningInstanceRecord | undefined;
}): boolean {
	if (input.hasProtocolUrl) return false;
	return input.livePrimary === undefined;
}

export type SingleInstancePromptContext =
	| {
			readonly role: "primary";
			readonly running: InstanceDescriptor;
			readonly attempted?: Pick<ParsedSecondInstance, "execPath" | "descriptor">;
	  }
	| {
			readonly role: "secondary";
			readonly attempted: InstanceDescriptor;
	  };

// oxlint-disable no-control-regex -- strip control/bidi characters before showing paths in a native dialog
const DIALOG_UNSAFE =
	/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;
// oxlint-enable no-control-regex

const MAC_APP_BUNDLE_RE = /(?:^|[\\/])([^\\/]+\.app)(?:[\\/]|$)/i;

function sanitizeDialogText(text: string): string {
	return text.replace(DIALOG_UNSAFE, " ").replace(/\s+/gu, " ").trim();
}

function macAppBundleName(execPath: string | undefined): string | undefined {
	if (!execPath) return undefined;
	const match = MAC_APP_BUNDLE_RE.exec(execPath);
	return match?.[1] ? sanitizeDialogText(match[1]) : undefined;
}

function trackDisplayName(track: AppEnvironment): string {
	if (track === "preview") return "Kilo Desktop Preview";
	if (track === "development") return "Kilo Desktop Dev";
	return "Kilo Desktop";
}

function describeInstance(descriptor: InstanceDescriptor): string {
	const name = macAppBundleName(descriptor.execPath) ?? trackDisplayName(descriptor.track);
	return `${name} (${sanitizeDialogText(descriptor.version)})`;
}

function describeAttempted(
	attempted: Pick<ParsedSecondInstance, "execPath" | "descriptor"> | undefined,
): string | undefined {
	if (!attempted) return undefined;
	if (attempted.descriptor) return describeInstance(attempted.descriptor);
	return macAppBundleName(attempted.execPath);
}

export function singleInstancePrompt(context: SingleInstancePromptContext): {
	readonly message: string;
	readonly detail: string;
} {
	const message = "Only one Kilo Desktop can run at a time";
	if (context.role === "secondary") {
		return {
			message,
			detail: `Another instance of Kilo Desktop is already running. Quit it first to open ${describeInstance(context.attempted)}.`,
		};
	}

	const runningLabel = describeInstance(context.running);
	const attemptedLabel = describeAttempted(context.attempted);
	if (!attemptedLabel || attemptedLabel === runningLabel) {
		return {
			message,
			detail: `${runningLabel} is already running. Quit this window first to start another instance.`,
		};
	}
	return {
		message,
		detail: `${runningLabel} is already running. Quit it first to open ${attemptedLabel}.`,
	};
}

function orUndefined<T>(read: () => T): T | undefined {
	try {
		return read();
	} catch {
		return undefined;
	}
}

const nodeSingleInstanceFs: SingleInstanceFs = {
	readFile: (target) => orUndefined(() => readFileSync(target, "utf8")),
	writeFile: (target, content) => {
		writeFileSync(target, content, "utf8");
	},
	removeFile: (target) => {
		unlinkSync(target);
	},
	readlink: (target) => orUndefined(() => readlinkSync(target)),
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
