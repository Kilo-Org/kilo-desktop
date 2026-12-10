import { readFile, rename, writeFile } from "node:fs/promises";

import { z } from "zod";

/** A byte range `[start, end)` of a file and how many of its leading bytes are on disk. */
export interface DownloadPart {
	readonly start: number;
	readonly end: number;
	completed: number;
}

export interface PartSizing {
	readonly targetParts: number;
	readonly minPartBytes: number;
	readonly maxPartBytes: number;
}

export function planParts(sizeBytes: number, sizing: PartSizing): DownloadPart[] {
	const partSize = Math.min(
		sizing.maxPartBytes,
		Math.max(sizing.minPartBytes, Math.ceil(sizeBytes / sizing.targetParts)),
	);
	const parts: DownloadPart[] = [];
	for (let start = 0; start < sizeBytes; start += partSize) {
		parts.push({ start, end: Math.min(sizeBytes, start + partSize), completed: 0 });
	}
	return parts;
}

export function completedBytes(parts: readonly DownloadPart[]): number {
	return parts.reduce((total, part) => total + part.completed, 0);
}

const sidecarSchema = z.object({
	modelId: z.string(),
	quantizationId: z.string(),
	totalBytes: z.number().int().positive(),
	sha256: z.string(),
	parts: z
		.array(
			z.object({
				start: z.number().int().nonnegative(),
				end: z.number().int().positive(),
				completed: z.number().int().nonnegative(),
			}),
		)
		.min(1),
});

/** What a `.part` file holds: the artifact it belongs to and the progress of each part. */
export type PartialSidecar = z.infer<typeof sidecarSchema>;

function coversFile(sidecar: PartialSidecar): boolean {
	let expectedStart = 0;
	for (const part of sidecar.parts) {
		if (part.start !== expectedStart || part.end <= part.start) return false;
		if (part.completed > part.end - part.start) return false;
		expectedStart = part.end;
	}
	return expectedStart === sidecar.totalBytes;
}

/** The sidecar at `sidecarPath`, or undefined when it is missing or does not describe a usable partial. */
export async function readSidecar(sidecarPath: string): Promise<PartialSidecar | undefined> {
	try {
		const parsed = sidecarSchema.safeParse(JSON.parse(await readFile(sidecarPath, "utf8")));
		return parsed.success && coversFile(parsed.data) ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

export function sidecarTempPath(sidecarPath: string): string {
	return `${sidecarPath}.tmp`;
}

/** Replaces the sidecar in one step, so a crash mid-write leaves the previous one readable. */
export async function writeSidecar(sidecarPath: string, sidecar: PartialSidecar): Promise<void> {
	const tempPath = sidecarTempPath(sidecarPath);
	await writeFile(tempPath, JSON.stringify(sidecar));
	await rename(tempPath, sidecarPath);
}
