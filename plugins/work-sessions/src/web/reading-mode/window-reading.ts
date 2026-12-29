import type { PluginSdk } from "@kilo-desktop/kernel";
import { Navigation, Reading, ReadingUsage, Theme } from "@kilo-desktop/plugin-shell/contracts";
import type { FocusVisitSummary } from "@kilo-desktop/ui/components/reading/focus-reader";
import {
	countBucket,
	daysSince,
	durationBucket,
	roundToTen,
} from "@kilo-desktop/ui/lib/reading/buckets";
import {
	ReadingFocusController,
	type FocusEntrySource,
	type FocusExitReason,
	type FocusPane,
	type FocusTargetBase,
	type ReadingFocusSession,
} from "@kilo-desktop/ui/lib/reading/focus-controller";
import { resolveReadingBackground } from "@kilo-desktop/ui/lib/reading/reading-theme";
import { DEFAULT_READING_SETTINGS } from "@kilo-desktop/ui/lib/reading/settings";

import type { PaneReading, PaneReadingView, ReadablePane } from "../../contracts";
import { trackerFor, type Track } from "../shared/telemetry";

export const READING_TAKEOVER = "kilo.work-sessions/reading-mode";
const MAX_VISIT_SECONDS = 4 * 3600;

type Session = ReadingFocusSession;

const paneKey = ({ workSessionId, paneId }: FocusPane) => `${workSessionId}/${paneId}`;

/** Counters for the open visit, beyond what the reader itself counts. */
interface VisitExtras {
	settingsChanged: number;
	/** Ids of what was saved, so undoing a removal doesn't count twice. */
	readonly saved: Set<string>;
	finishedWhileReading: boolean;
	summary: FocusVisitSummary | null;
}

const newExtras = (): VisitExtras => ({
	settingsChanged: 0,
	saved: new Set(),
	finishedWhileReading: false,
	summary: null,
});

/**
 * Reading Mode's workings in one window, behind `kilo.work-sessions/reading-mode`
 * (which decides when it may start and must end). Panes offer their content
 * while mounted; the take-over holds the container the pane being read
 * portals into. Also reports each visit, content-free
 * (docs/telemetry/reading-mode.md).
 */
export class WindowReading {
	readonly controller = new ReadingFocusController();
	readonly track: Track;
	/** Told when a visit ends, after its telemetry. */
	onEnded: (session: Session, reason: FocusExitReason, copied: boolean) => void = () => {};
	readonly #panes = new Map<
		string,
		{ readonly pane: FocusPane; readonly handle: PaneReading; offer: ReadablePane | null }
	>();
	#entering: Promise<boolean> | null = null;
	readonly #slotListeners = new Set<() => void>();
	#toastSlot: HTMLElement | null = null;
	#extras = newExtras();

	constructor(readonly sdk: PluginSdk) {
		this.track = trackerFor(sdk);
		this.controller.openTakeover = async () => {
			await sdk.domainObjects.get(Navigation)?.methods.openTakeover({ takeover: READING_TAKEOVER });
		};
		this.controller.closeTakeover = async () => {
			await sdk.domainObjects.get(Navigation)?.methods.closeTakeover({});
		};
		this.controller.onEnded = (session, reason) => this.#ended(session, reason);
	}

	/** What the pane offers; undefined for one that isn't mounted or can't be read. */
	offerOf(pane: FocusPane): ReadablePane | undefined {
		return this.#panes.get(paneKey(pane))?.offer ?? undefined;
	}

	/**
	 * Starts reading, unless something is being read or about to be: then that
	 * goes on. False when the pane can't be read any more.
	 */
	async enter(
		pane: FocusPane,
		target: FocusTargetBase,
		source: FocusEntrySource,
	): Promise<boolean> {
		if (this.controller.session()) return true;
		this.#entering ??= this.#start(pane, target, source).finally(() => {
			this.#entering = null;
		});
		return this.#entering;
	}

	async #start(
		pane: FocusPane,
		target: FocusTargetBase,
		source: FocusEntrySource,
	): Promise<boolean> {
		const context = this.offerOf(pane)?.entryContext(target) ?? { blockCount: 0, streaming: false };
		this.#extras = newExtras();
		const usage = await this.sdk.domainObjects
			.get(ReadingUsage)
			?.methods.recordFocusEntered(undefined)
			.catch(() => null);
		// The pane may have closed, or its work session been left, meanwhile.
		if (!this.offerOf(pane)) return false;
		const settings = this.sdk.domainObjects.get(Reading)?.getState() ?? DEFAULT_READING_SETTINGS;
		const appMode = this.sdk.domainObjects.get(Theme)?.getState().mode ?? "dark";
		const now = Date.now();
		this.track("focus-entered", {
			surface: target.kind,
			source,
			isFirstTime: (usage?.focusVisits ?? 0) === 0,
			lifetimeVisits: countBucket((usage?.focusVisits ?? 0) + 1),
			daysSinceLastVisit: daysSince(usage?.lastFocusEnteredAt ?? null, now),
			secondsSinceLastExit: usage?.lastFocusExit
				? Math.min(86_400, Math.round((now - usage.lastFocusExit.at) / 1000))
				: null,
			blockCount: countBucket(context.blockCount),
			startBlockPct:
				context.blockCount === 0 ? 0 : roundToTen(((target.block + 1) / context.blockCount) * 100),
			streaming: context.streaming,
			background: resolveReadingBackground(settings, appMode),
			dimOtherParagraphs: settings.dimOtherParagraphs,
			font: settings.font,
		});
		await this.controller.enter(pane, target, source);
		return true;
	}

	readonly setToastSlot = (slot: HTMLElement | null): void => {
		if (this.#toastSlot === slot) return;
		this.#toastSlot = slot;
		for (const listener of [...this.#slotListeners]) listener();
	};

	/** The reader reported its visit as it unmounted. */
	visitEnded(summary: FocusVisitSummary): void {
		this.#extras.summary = summary;
	}

	noteSettingChanged(): void {
		if (this.controller.session()) this.#extras.settingsChanged += 1;
	}

	noteSaved(itemId: string): void {
		if (this.controller.session()) this.#extras.saved.add(itemId);
	}

	/** The pane's handle; the same one each time, so handing it over re-renders nothing. */
	paneReading(workSessionId: string, paneId: string): PaneReading {
		const pane = { workSessionId, paneId };
		const known = this.#panes.get(paneKey(pane));
		if (known) return known.handle;
		const handle = this.#createHandle(pane);
		this.#panes.set(paneKey(pane), { pane, handle, offer: null });
		return handle;
	}

	/** Drops the handles of panes that are gone. */
	forgetPanesExcept(exists: (workSessionId: string, paneId: string) => boolean): void {
		for (const [key, { pane, offer }] of this.#panes) {
			if (!offer && !exists(pane.workSessionId, pane.paneId)) this.#panes.delete(key);
		}
	}

	#createHandle(pane: FocusPane): PaneReading {
		const { controller } = this;
		let shown: PaneReadingView | null = null;
		const key = paneKey(pane);
		const sessionHere = () => {
			const session = controller.session();
			return session && paneKey(session) === key ? session : null;
		};
		return {
			offer: (readable) => {
				// Targets only ever go back to the pane that made them.
				const offered = readable as unknown as ReadablePane;
				const entry = this.#panes.get(key);
				if (entry) entry.offer = offered;
				const stop = controller.register({
					...pane,
					kind: "pane",
					available: () => offered.available(),
					targetNearMiddle: () => offered.targetNearMiddle(),
					reveal: (target) => offered.reveal(target),
					entryContext: (target) => offered.entryContext(target),
				});
				return () => {
					if (entry?.offer === offered) entry.offer = null;
					stop();
				};
			},
			changed: () => controller.changed(),
			enter: async (target, source) => void (await this.enter(pane, target, source)),
			view: () => {
				const session = sessionHere();
				if (!session) {
					shown = null;
					return null;
				}
				const { target } = session;
				const container = controller.container();
				const toastSlot = this.#toastSlot;
				if (
					shown?.target !== target ||
					shown.container !== container ||
					shown.toastSlot !== toastSlot
				) {
					shown = { target, container, toastSlot };
				}
				return shown;
			},
			subscribe: (listener) => {
				const stop = controller.subscribe(listener);
				this.#slotListeners.add(listener);
				return () => {
					stop();
					this.#slotListeners.delete(listener);
					// Nobody looks any more: don't hold on to the take-over's elements.
					shown = null;
				};
			},
			noteFinished: () => {
				if (sessionHere()) this.#extras.finishedWhileReading = true;
			},
		};
	}

	#ended(session: Session, reason: FocusExitReason): void {
		const { summary, settingsChanged, saved, finishedWhileReading } = this.#extras;
		this.#extras = newExtras();
		const seconds = summary?.durationSeconds ?? Math.round((Date.now() - session.startedAt) / 1000);
		this.track("focus-exited", {
			surface: session.target.kind,
			exitReason: reason,
			duration: durationBucket(seconds),
			durationSeconds: Math.min(seconds, MAX_VISIT_SECONDS),
			activeSeconds: Math.min(summary?.activeSeconds ?? 0, MAX_VISIT_SECONDS),
			blocksVisited: countBucket(summary?.blocksVisited ?? 0),
			maxBlockPct: roundToTen(summary?.maxBlockPct ?? 0),
			movesByKeys: countBucket(summary?.movesByKeys ?? 0),
			movesByScroll: countBucket(summary?.movesByScroll ?? 0),
			movesByPointer: countBucket(summary?.movesByPointer ?? 0),
			settingsChanged: countBucket(settingsChanged),
			savesCreated: countBucket(saved.size),
			copies: countBucket(summary?.copies ?? 0),
			typingAttempts: countBucket(summary?.typingAttempts ?? 0),
			findAttempts: countBucket(summary?.findAttempts ?? 0),
			replyFinishedWhileReading: finishedWhileReading,
		});
		void this.sdk.domainObjects
			.get(ReadingUsage)
			?.methods.recordFocusExited(undefined)
			.catch(() => {});
		this.onEnded(session, reason, (summary?.copies ?? 0) > 0);
	}
}
