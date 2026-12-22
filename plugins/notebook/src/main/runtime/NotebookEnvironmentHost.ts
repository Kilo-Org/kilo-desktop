import type { KernelLogger } from "@kilo-desktop/kernel";

/**
 * Policy for how `runtimed` treats conda environments and workspace project files
 * while Kilo Desktop owns the desktop environment-management boundary.
 */
export type EnvironmentHostCondaMode = "standalone" | "host_managed";
export type EnvironmentHostProjectFileOrder = "default" | "conda_first";

export interface EnvironmentHostHandle {
	close(): Promise<void>;
}

export type OpenEnvironmentHostRegistration = (options: {
	readonly socketPath: string;
	readonly condaMode: EnvironmentHostCondaMode;
	readonly projectFileOrder: EnvironmentHostProjectFileOrder;
}) => Promise<EnvironmentHostHandle | null>;

export interface NotebookEnvironmentHostOptions {
	readonly socketPath: string;
	readonly openRegistration: OpenEnvironmentHostRegistration;
	readonly logger?: Pick<KernelLogger, "info" | "warn">;
	readonly condaMode?: EnvironmentHostCondaMode;
	readonly projectFileOrder?: EnvironmentHostProjectFileOrder;
}

/**
 * Owns Kilo Desktop's in-memory `EnvironmentHost` lease on `runtimed`.
 *
 * Opening the lease tells `runtimed` that Kilo Desktop owns conda environment
 * creation/updates (`host_managed`) and resolves workspace project files with
 * Conda taking precedence (`conda_first`). Holding the handle open keeps the
 * lease alive; closing it (or KD exiting) lets standalone `runtimed` fall back
 * cleanly to its own defaults.
 *
 * Calls serialize onto one tail chain, matching {@link NotebookTelemetryPermission},
 * so concurrent connect/dispose transitions cannot race.
 */
export class NotebookEnvironmentHost {
	readonly #options: NotebookEnvironmentHostOptions;
	#handle: EnvironmentHostHandle | null = null;
	#disposed = false;
	#tail: Promise<void> = Promise.resolve();

	constructor(options: NotebookEnvironmentHostOptions) {
		this.#options = options;
	}

	ensureRegistered(): Promise<void> {
		return this.#enqueue(async () => {
			if (this.#disposed || this.#handle) return;
			const handle = await this.#options.openRegistration({
				socketPath: this.#options.socketPath,
				condaMode: this.#options.condaMode ?? "host_managed",
				projectFileOrder: this.#options.projectFileOrder ?? "conda_first",
			});
			if (!handle) return;
			if (this.#disposed) {
				await handle.close().catch(() => undefined);
				return;
			}
			this.#handle = handle;
		});
	}

	/** Re-opens the lease if an attached daemon restarted without one. */
	refresh(): Promise<void> {
		return this.#enqueue(async () => {
			if (this.#disposed) return;
			if (this.#handle) {
				await this.#handle.close().catch(() => undefined);
				this.#handle = null;
			}
			const handle = await this.#options.openRegistration({
				socketPath: this.#options.socketPath,
				condaMode: this.#options.condaMode ?? "host_managed",
				projectFileOrder: this.#options.projectFileOrder ?? "conda_first",
			});
			if (!handle) return;
			if (this.#disposed) {
				await handle.close().catch(() => undefined);
				return;
			}
			this.#handle = handle;
		});
	}

	dispose(): Promise<void> {
		this.#disposed = true;
		return this.#enqueue(async () => {
			const handle = this.#handle;
			this.#handle = null;
			if (!handle) return;
			await handle.close().catch(() => undefined);
		});
	}

	#enqueue(work: () => Promise<void>): Promise<void> {
		const next = this.#tail.then(work);
		this.#tail = next.catch(() => undefined);
		return next;
	}
}
