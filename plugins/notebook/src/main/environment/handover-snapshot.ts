import { writeFile as atomicWriteFile } from "atomically";

import type { KernelLogger } from "@kilo-desktop/kernel";

import type { NotebookEnvHandoverState } from "../../contracts/index.js";

/** The snapshot's file name inside kilo.notebook's storage directory. */
export const HANDOVER_SNAPSHOT_FILE = "conda-handover.json";

/** Long enough to fold a conda transaction's per-package steps into one write. */
const WRITE_DELAY_MS = 250;

export interface HandoverSnapshot {
	readonly notebooks: Readonly<Record<string, NotebookEnvHandoverState>>;
	readonly directories: Readonly<Record<string, NotebookEnvHandoverState>>;
}

export interface HandoverSnapshotFileOptions {
	readonly path: string;
	readonly logger: Pick<KernelLogger, "warn">;
	readonly writeDelayMs?: number;
	readonly writeFile?: (path: string, content: string) => Promise<void>;
}

const writeUtf8 = (path: string, content: string) =>
	atomicWriteFile(path, content, { encoding: "utf8" });

/**
 * Mirrors the connected notebooks' conda handover states to the JSON file
 * `notebooks_diagnose` reads (the notebook Kilo plugin, in the Kilo server
 * process, finds it through `KILO_NOTEBOOK_HANDOVER_STATE_PATH`).
 *
 * - The file's path and shape are this class's contract with that reader; a
 *   kv namespace would tie the reader to an on-disk layout the host does not
 *   promise.
 * - A conda setup reports one progress step per linked package, so updates
 *   land in memory and a burst becomes one trailing write. Writes are async,
 *   serialized and atomic (`atomically`): the main thread never blocks on the
 *   disk and the reader never sees a torn file.
 * - `directories` is derived on write (per working directory, the state of
 *   the connected notebook updated last), so it never outlives its notebooks.
 * - Each launch starts from an empty snapshot and `dispose` writes one, so a
 *   previous run's state is never reported. A failed write is logged once per
 *   failure streak; diagnosis then falls back to the runtime's own report.
 */
export class HandoverSnapshotFile {
	readonly #path: string;
	readonly #logger: Pick<KernelLogger, "warn">;
	readonly #writeDelayMs: number;
	readonly #writeFile: (path: string, content: string) => Promise<void>;
	/** Insertion order is update order, so the last state per directory is the newest. */
	readonly #notebooks = new Map<string, NotebookEnvHandoverState>();
	#timer: NodeJS.Timeout | undefined;
	#writes: Promise<void> = Promise.resolve();
	#failing = false;
	#disposed = false;

	constructor(options: HandoverSnapshotFileOptions) {
		this.#path = options.path;
		this.#logger = options.logger;
		this.#writeDelayMs = options.writeDelayMs ?? WRITE_DELAY_MS;
		this.#writeFile = options.writeFile ?? writeUtf8;
		this.#schedule(0);
	}

	set(notebookId: string, state: NotebookEnvHandoverState): void {
		if (this.#disposed) return;
		this.#notebooks.delete(notebookId);
		this.#notebooks.set(notebookId, state);
		this.#schedule(this.#writeDelayMs);
	}

	delete(notebookId: string): void {
		if (this.#disposed || !this.#notebooks.delete(notebookId)) return;
		this.#schedule(this.#writeDelayMs);
	}

	snapshot(): HandoverSnapshot {
		const notebooks: Record<string, NotebookEnvHandoverState> = {};
		const directories: Record<string, NotebookEnvHandoverState> = {};
		for (const [notebookId, state] of this.#notebooks) {
			notebooks[notebookId] = state;
			if (state.workingDirectory) directories[state.workingDirectory] = state;
		}
		return { notebooks, directories };
	}

	/** Writes a pending change now; settles once every queued write has. */
	flush(): Promise<void> {
		if (this.#timer) {
			clearTimeout(this.#timer);
			this.#timer = undefined;
			this.#enqueueWrite();
		}
		return this.#writes;
	}

	/** Writes the empty snapshot; later updates are ignored. */
	dispose(): Promise<void> {
		if (this.#disposed) return this.#writes;
		this.#disposed = true;
		this.#notebooks.clear();
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#enqueueWrite();
		return this.#writes;
	}

	/** A write already scheduled picks up every later change, so bursts coalesce. */
	#schedule(delayMs: number): void {
		if (this.#timer) return;
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.#enqueueWrite();
		}, delayMs);
		this.#timer.unref?.();
	}

	#enqueueWrite(): void {
		this.#writes = this.#writes.then(() => this.#write());
	}

	async #write(): Promise<void> {
		try {
			await this.#writeFile(this.#path, JSON.stringify(this.snapshot()));
			this.#failing = false;
		} catch (error) {
			if (this.#failing) return;
			this.#failing = true;
			this.#logger.warn(
				`Could not write the notebook conda handover snapshot to ${this.#path}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}
}
