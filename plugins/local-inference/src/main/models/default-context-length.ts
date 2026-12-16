import { stat } from "node:fs/promises";

import type { LocalInferenceHardwareProfile, LocalModel, ModelLaunchRecipe } from "../../contracts";
import type { LocalServerSettings } from "../../shared/settings/server-settings";
import { launchFlags } from "../integrations/kilo-provider-config";
import {
	estimateContextMemoryBytes,
	KV_CELL_PADDING,
	readGgufModelMetadataFromFile,
	type GgufModelMetadata,
} from "./gguf";

const MEBIBYTE = 1024 ** 2;
const GIBIBYTE = 1024 ** 3;

export const DEFAULT_TARGET_CONTEXT_LENGTH = 131_072;
export const DEFAULT_LLAMA_SERVER_PARALLEL = 4;

const CONTEXT_STEPS = [131_072, 65_536, 32_768, 16_384, 8_192, 4_096] as const;
const MEMORY_OVERHEAD_MULTIPLIER = 1.02;
const MEMORY_OVERHEAD_FIXED_BYTES = 256 * MEBIBYTE;
const OS_MIN_RESERVE_BYTES = 8 * GIBIBYTE;
const OS_RESERVE_RATIO = 0.1;
const APPLE_WIRED_MEMORY_RATIO = 0.75;
const DEDICATED_GPU_MARGIN_BYTES = 1 * GIBIBYTE;

interface FileStatSummary {
	readonly size: number;
	readonly mtimeMs: number;
}

interface LoggerLike {
	warn(message: string): void;
}

export interface DefaultContextLookupOptions {
	readonly readHardware: () => Promise<LocalInferenceHardwareProfile>;
	readonly logger: LoggerLike;
	readonly readMetadata?: (filePath: string) => Promise<GgufModelMetadata>;
	readonly statFile?: (filePath: string) => Promise<FileStatSummary>;
}

/**
 * Memory budget available for a local model's weights + KV/state buffers.
 * Apple Silicon is bounded by both macOS's ~75% wired GPU limit and OS RAM reserve;
 * dedicated GPUs reserve 1 GiB matching llama.cpp's `--fit-target`.
 */
export function usableMemoryBytes(hardware: LocalInferenceHardwareProfile): number {
	if (hardware.kind === "dedicated-gpu") {
		return Math.max(0, hardware.memoryTotalBytes - DEDICATED_GPU_MARGIN_BYTES);
	}
	const total = hardware.memoryTotalBytes;
	const osReserve = Math.max(OS_MIN_RESERVE_BYTES, Math.floor(total * OS_RESERVE_RATIO));
	const afterReserve = Math.max(0, total - osReserve);
	if (hardware.kind === "unified-memory" && hardware.accelerator === "metal") {
		return Math.min(Math.floor(total * APPLE_WIRED_MEMORY_RATIO), afterReserve);
	}
	return afterReserve;
}

function alignDownToCells(tokens: number): number {
	return Math.max(KV_CELL_PADDING, Math.floor(tokens / KV_CELL_PADDING) * KV_CELL_PADDING);
}

function contextCandidates(modelMaxContext: number | undefined): number[] {
	const ceiling =
		modelMaxContext !== undefined
			? Math.min(DEFAULT_TARGET_CONTEXT_LENGTH, alignDownToCells(modelMaxContext))
			: DEFAULT_TARGET_CONTEXT_LENGTH;
	const candidates: number[] = [];
	const push = (value: number) => {
		if (value >= KV_CELL_PADDING && !candidates.includes(value)) {
			candidates.push(value);
		}
	};
	push(ceiling);
	for (const step of CONTEXT_STEPS) {
		if (step <= ceiling) push(step);
	}
	return candidates.toSorted((left, right) => right - left);
}

function parseParallelFlag(
	flags: Readonly<Record<string, string>> | undefined,
): number | undefined {
	if (!flags) return undefined;
	const raw = flags["parallel"] ?? flags["np"];
	if (raw === undefined) return undefined;
	const parsed = Number.parseInt(raw, 10);
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Effective `--parallel` slot count for memory sizing: router CLI flags override
 * per-model INI flags in llama-server, and omission resolves to auto (4 slots).
 */
export function effectiveParallelSlots(
	model: LocalModel,
	serverSettings?: LocalServerSettings,
	recipe: ModelLaunchRecipe | null = null,
): number {
	return (
		parseParallelFlag(serverSettings?.llamaFlags) ??
		parseParallelFlag(launchFlags(model, null)) ??
		parseParallelFlag(launchFlags({ ...model, settings: undefined }, recipe)) ??
		DEFAULT_LLAMA_SERVER_PARALLEL
	);
}

export function computeDefaultContextLength(input: {
	readonly metadata: GgufModelMetadata;
	readonly weightBytes: number;
	readonly hardware: LocalInferenceHardwareProfile;
	readonly parallel?: number;
}): number {
	const candidates = contextCandidates(input.metadata.contextLength);
	const budget = usableMemoryBytes(input.hardware);
	const parallel = input.parallel ?? DEFAULT_LLAMA_SERVER_PARALLEL;
	for (const candidate of candidates) {
		const contextBytes = estimateContextMemoryBytes(input.metadata, candidate, { parallel });
		const required = Math.ceil(
			(input.weightBytes + contextBytes) * MEMORY_OVERHEAD_MULTIPLIER + MEMORY_OVERHEAD_FIXED_BYTES,
		);
		if (required <= budget) {
			return candidate;
		}
	}
	return candidates[candidates.length - 1] ?? 4_096;
}

const SHARD_PATTERN = /^(.*-)00001(-of-(\d{5})\.gguf)$/i;
const MAX_SHARD_COUNT = 1024;

async function totalWeightBytes(
	model: LocalModel,
	primarySize: number,
	statFile: (filePath: string) => Promise<FileStatSummary>,
): Promise<number> {
	const seen = new Set([model.path]);
	const extraPaths: string[] = [];
	const pushPath = (filePath: string) => {
		if (seen.has(filePath)) return;
		seen.add(filePath);
		extraPaths.push(filePath);
	};

	for (const entry of model.catalog?.files ?? []) {
		pushPath(entry.path);
	}

	const shardMatch = SHARD_PATTERN.exec(model.path);
	if (shardMatch) {
		const prefix = shardMatch[1] ?? "";
		const suffix = shardMatch[2] ?? "";
		const shardCount = Number.parseInt(shardMatch[3] ?? "", 10);
		if (shardCount >= 2 && shardCount <= MAX_SHARD_COUNT) {
			for (let index = 2; index <= shardCount; index += 1) {
				pushPath(`${prefix}${String(index).padStart(5, "0")}${suffix}`);
			}
		}
	}

	const floor = model.sizeBytes ?? 0;
	if (extraPaths.length === 0) return Math.max(primarySize, floor);
	const sizes = await Promise.all(
		extraPaths.map(async (filePath) => {
			try {
				return (await statFile(filePath)).size;
			} catch {
				// Ignore missing or unreadable auxiliary files.
				return 0;
			}
		}),
	);
	return Math.max(
		sizes.reduce((sum, size) => sum + size, primarySize),
		floor,
	);
}

interface CachedMetadata {
	readonly size: number;
	readonly mtimeMs: number;
	readonly metadata: GgufModelMetadata | null;
}

/**
 * Resolves a machine-sized default `ctx-size` for a local model by reading its GGUF header
 * (cached per path + size + mtime) and fitting against the host's hardware profile.
 * Returns `undefined` if the file cannot be parsed or hardware detection fails.
 */
export function createDefaultContextLookup(
	options: DefaultContextLookupOptions,
): (
	model: LocalModel,
	serverSettings?: LocalServerSettings,
	recipe?: ModelLaunchRecipe | null,
) => Promise<number | undefined> {
	const readMetadata = options.readMetadata ?? readGgufModelMetadataFromFile;
	const statFile = options.statFile ?? stat;
	const cache = new Map<string, CachedMetadata>();

	return async (model, serverSettings, recipe = null) => {
		let primaryStat: FileStatSummary;
		try {
			primaryStat = await statFile(model.path);
		} catch {
			return undefined;
		}

		let cached = cache.get(model.path);
		if (!cached || cached.size !== primaryStat.size || cached.mtimeMs !== primaryStat.mtimeMs) {
			let metadata: GgufModelMetadata | null = null;
			try {
				metadata = await readMetadata(model.path);
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				options.logger.warn(
					`Could not read GGUF header for "${model.id}" (${reason}); using llama-server default context.`,
				);
			}
			cached = { size: primaryStat.size, mtimeMs: primaryStat.mtimeMs, metadata };
			cache.set(model.path, cached);
		}

		if (!cached.metadata) return undefined;

		let hardware: LocalInferenceHardwareProfile;
		try {
			hardware = await options.readHardware();
		} catch {
			return undefined;
		}

		const weightBytes = await totalWeightBytes(model, primaryStat.size, statFile);
		const parallel = effectiveParallelSlots(model, serverSettings, recipe);
		return computeDefaultContextLength({
			metadata: cached.metadata,
			weightBytes,
			hardware,
			parallel,
		});
	};
}
