import type { RenderProcessGoneDetails, WebContents } from "electron";

/*
 * Brings a window back after its renderer process dies (most often out of
 * memory). Without this the window stays blank until it is closed: work runs
 * in main and the sidecars, so nothing but the view is lost.
 *
 * - Each window has its own recovery, which lives as long as its webContents.
 * - A renderer that keeps dying is not reloaded forever: after
 *   `MAX_RELOADS` within `RELOAD_WINDOW_MS`, the person is asked first.
 * - The reload is deferred: Electron is still tearing the old process down
 *   while it emits `render-process-gone`.
 */

const MAX_RELOADS = 3;
const RELOAD_WINDOW_MS = 60_000;

export interface RendererRecoveryOptions {
	readonly log: (message: string) => void;
	/** True while the app is quitting, when a renderer going away is expected. */
	readonly isQuitting: () => boolean;
	/** Asks whether to reload a window that keeps crashing; false closes it. */
	readonly confirmReload: () => Promise<boolean>;
	readonly close: () => void;
	readonly now?: () => number;
}

export function recoverRenderer(
	contents: Pick<WebContents, "on" | "reload" | "isDestroyed">,
	options: RendererRecoveryOptions,
): void {
	const now = options.now ?? Date.now;
	let reloads: number[] = [];
	const unneeded = () => contents.isDestroyed() || options.isQuitting();

	const recover = async () => {
		reloads = reloads.filter((at) => now() - at < RELOAD_WINDOW_MS);
		if (reloads.length >= MAX_RELOADS) {
			const reload = await options.confirmReload();
			if (unneeded()) return;
			if (!reload) return options.close();
			reloads = [];
		}
		reloads.push(now());
		contents.reload();
	};

	contents.on("render-process-gone", (_event, details: RenderProcessGoneDetails) => {
		if (details.reason === "clean-exit" || options.isQuitting()) return;
		options.log(`Renderer process gone (${details.reason}, exit code ${details.exitCode}).`);
		setImmediate(() => {
			if (unneeded()) return;
			recover().catch((error: unknown) => {
				options.log(`Could not recover the window: ${String(error)}`);
			});
		});
	});
}
