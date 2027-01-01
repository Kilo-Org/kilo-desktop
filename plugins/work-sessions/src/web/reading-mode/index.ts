import { KernelCommand, type PluginSdk } from "@kilo-desktop/kernel";
import { Takeover } from "@kilo-desktop/plugin-shell/contracts";
import type { ReadingFocusSession } from "@kilo-desktop/ui/lib/reading/focus-controller";

import {
	Panes,
	READING_AVAILABLE_KEY,
	ReadingMode,
	SavedItems,
	WorkSessionNavigation,
	type ReadingNow,
} from "../../contracts";
import { bindPaneReading } from "../shared/pane-reading";
import { trackerFor } from "../shared/telemetry";
import { createReadingTakeover } from "./ReadingTakeover";
import { WindowReading } from "./window-reading";

const AVAILABLE_KEY = READING_AVAILABLE_KEY.slice(READING_AVAILABLE_KEY.indexOf("/") + 1);

const readingOf = ({
	workSessionId,
	paneId,
	target,
	startedAt,
}: ReadingFocusSession): ReadingNow => ({
	workSessionId,
	paneId,
	surface: target.kind,
	startedAt,
});

/**
 * The reading mode area: `kilo.work-sessions/reading-mode`, the one take-over
 * and the shortcut. This object owns the rules, whatever is being read:
 *
 * - Only the open work session's active pane can be read, and not while a
 *   work sessions view covers it.
 * - Reading ends when the person leaves, opens another work session or a
 *   view, or the pane closes.
 *
 * Pop-out windows have no Reading Mode; the shortcut there only says so.
 */
export function activateReadingMode(sdk: PluginSdk): void {
	for (const id of ["exit-reading-mode", "move-in-reading-mode"] as const) {
		// Listed in keyboard help; the reader handles the keys itself.
		sdk.extensions.implement(KernelCommand, id, () => undefined);
	}
	if (sdk.context.get("kernel/secondaryWindow")) {
		const track = trackerFor(sdk);
		sdk.extensions.implement(KernelCommand, "toggle-reading-mode", () =>
			track("focus-entry-failed", { reason: "secondary-window" }),
		);
		return;
	}

	const reading = new WindowReading(sdk);
	const { controller } = reading;
	sdk.onDispose(bindPaneReading((...pane) => reading.paneReading(...pane)));
	sdk.extensions.implement(Takeover, "reading-mode", createReadingTakeover(reading));

	/** The active pane of the work session on screen, when it can be read. */
	const activePane = () => {
		const window = sdk.domainObjects.get(WorkSessionNavigation)?.getState();
		const workSessionId = window?.activeWorkSessionId;
		if (!workSessionId || window?.view) return undefined;
		const paneId = sdk.domainObjects.get(Panes)?.getState().byWorkSession[
			workSessionId
		]?.activePaneId;
		return paneId ? controller.source({ workSessionId, paneId }) : undefined;
	};
	const enterActivePane = async (source: "shortcut" | "other"): Promise<boolean> => {
		if (controller.session()) return true;
		const pane = activePane();
		const target = pane?.available() ? pane.targetNearMiddle() : null;
		if (!pane || !target) {
			reading.track("focus-entry-failed", { reason: pane ? "no-content" : "unavailable" });
			return false;
		}
		return reading.enter(pane, target, source);
	};

	sdk.extensions.implement(KernelCommand, "toggle-reading-mode", async () => {
		if (controller.session()) await controller.exit("shortcut");
		else await enterActivePane("shortcut");
	});

	sdk.domainObjects.provide(ReadingMode, (ctx) => {
		const publish = () => {
			const session = controller.session();
			const available = Boolean(activePane()?.available());
			const shown = ctx.state.reading;
			sdk.context.set(AVAILABLE_KEY, session !== null || available);
			if (available === ctx.state.available && shown?.startedAt === session?.startedAt) return;
			const next = session ? readingOf(session) : null;
			ctx.setState({ reading: next, available });
			if (next && next.startedAt !== shown?.startedAt) ctx.emit("entered", next);
		};
		const windowChanged = () => {
			const panes = ctx.domainObjects.get(Panes)?.getState().byWorkSession;
			if (panes) {
				reading.forgetPanesExcept((workSessionId, paneId) =>
					Boolean(panes[workSessionId]?.panes.some(({ id }) => id === paneId)),
				);
			}
			const session = controller.session();
			const window = ctx.domainObjects.get(WorkSessionNavigation)?.getState();
			const onScreen = window?.activeWorkSessionId === session?.workSessionId && !window?.view;
			if (session && window && !onScreen) void controller.exit("session-switched");
			publish();
		};
		reading.onEnded = (session, reason, copied) =>
			ctx.emit("exited", { ...readingOf(session), reason, copied });
		ctx.onDispose(controller.subscribe(publish));
		ctx.onDispose(() => void controller.exit("window-closed"));

		return {
			initialState: { reading: null, available: false },
			methods: {
				enter: async () => ({ entered: await enterActivePane("other") }),
				exit: () => controller.exit("other"),
			},
			start() {
				for (const domain of [WorkSessionNavigation, Panes] as const) {
					let stop: (() => void) | undefined;
					ctx.domainObjects.track(domain, {
						added: (handle) => {
							stop = handle.subscribe(windowChanged);
							publish();
						},
						removed: () => {
							stop?.();
							publish();
						},
					});
				}
				let stopSaved: (() => void) | undefined;
				ctx.domainObjects.track(SavedItems, {
					added: (handle) => {
						stopSaved = handle.on("added", ({ item }) => {
							const session = controller.session();
							// Undoing a removal adds an item back too, with the time it was first saved.
							const isNew = session !== null && item.createdAt >= session.startedAt;
							if (isNew && item.workSessionId === session.workSessionId) reading.noteSaved(item.id);
						});
					},
					removed: () => stopSaved?.(),
				});
			},
		};
	});
}
