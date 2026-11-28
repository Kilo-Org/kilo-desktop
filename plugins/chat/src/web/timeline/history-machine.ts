// Older-history paging for the transcript. The phases, attempt counter and
// stalled-page guard are adapted from opencode desktop's timeline history
// machine (packages/app/src/session/timeline/history-machine.ts, MIT,
// Copyright (c) 2025 opencode); see plugins/chat/THIRD_PARTY_NOTICES.md.

/*
 * When the transcript shows older history, as a pure state machine: the
 * scroller feeds it the store's paging facts and the reader's position, and
 * runs the effects it asks for.
 *
 * Older history comes from two places. `ChatStore` reads a shown session's
 * history in the background but keeps it hidden (`hiddenCount`); showing it
 * is instant, so it is revealed first (`reveal`, no loading state). Only when
 * nothing is hidden does a page come from the server (`load.start`).
 *
 * A detached reader near the top asks for more (`scroll.top`); a following
 * view whose content doesn't fill the viewport asks too, through a layout
 * check queued for the next frame (`fill` probe). After a reveal or a page
 * lands, one more check runs (`top` for a detached view, `fill` for a
 * following one), so paging continues until the view is filled or the
 * reader is no longer near the top. `attempt` advances on every change of
 * phase, so a probe, page or cooldown result from an earlier one is ignored.
 */

/** A detached reader within this distance of the top asks for older history. */
export const HISTORY_SCROLL_THRESHOLD = 200;

/** A page that never settles fails, so paging can't stay loading forever. */
export const HISTORY_LOAD_TIMEOUT_MS = 30_000;

/** After a failed page, scrolling near the top waits this long before it retries. */
export const HISTORY_RETRY_COOLDOWN_MS = 2_000;

/** A layout check for the next frame: `fill` while following, `top` while detached. */
export type HistoryProbe = "fill" | "top";

interface Target {
	readonly sessionId: string;
	/** Loaded messages the transcript doesn't show yet. */
	readonly hidden: number;
}

export type HistoryState =
	/** No session, or its first page is not loaded yet. */
	| { readonly status: "inactive"; readonly attempt: number }
	| {
			readonly status: "idle";
			readonly target: Target;
			readonly attempt: number;
			readonly probe?: HistoryProbe | undefined;
	  }
	| { readonly status: "loading"; readonly target: Target; readonly attempt: number }
	/**
	 * The last page failed. Once `coolingDown` ends the reader's own scroll
	 * retries it, and a following view checks its fill once.
	 */
	| {
			readonly status: "failed";
			readonly target: Target;
			readonly attempt: number;
			readonly coolingDown: boolean;
	  }
	/**
	 * Nothing older: nothing hidden and the server holds no more. `stalled`:
	 * the server still claims more, but the last page added nothing, so paging
	 * stops instead of looping until the oldest loaded message changes.
	 */
	| {
			readonly status: "exhausted";
			readonly target: Target;
			readonly attempt: number;
			readonly stalled?: { readonly oldest: string | undefined } | undefined;
	  };

export type HistoryEvent =
	| {
			readonly type: "sync";
			readonly sessionId: string | undefined;
			/** The session's first page is loaded. */
			readonly ready: boolean;
			readonly hidden: number;
			/** The server holds messages older than those loaded. */
			readonly more: boolean;
			readonly following: boolean;
			/** The oldest loaded message. */
			readonly oldest: string | undefined;
	  }
	/** A detached reader scrolled near the top. */
	| { readonly type: "scroll.top" }
	/** The content or the view changed size while following. */
	| { readonly type: "fill.requested" }
	/** A jump target (a map tick, a link) is not shown yet. */
	| { readonly type: "seek.requested" }
	| { readonly type: "probe.settled"; readonly attempt: number; readonly load: boolean }
	| {
			readonly type: "page.loaded";
			readonly attempt: number;
			readonly previous: string | undefined;
			readonly oldest: string | undefined;
			readonly more: boolean;
			readonly following: boolean;
	  }
	| { readonly type: "page.failed"; readonly attempt: number }
	| { readonly type: "page.timed-out"; readonly attempt: number }
	| { readonly type: "cooldown.settled"; readonly attempt: number; readonly following: boolean }
	| { readonly type: "disposed" };

export type HistoryEffect =
	| { readonly type: "probe.schedule"; readonly probe: HistoryProbe; readonly attempt: number }
	| { readonly type: "probe.cancel" }
	/** Show a page of the hidden messages (`ChatStore.loadMore` reveals before it reads). */
	| { readonly type: "reveal"; readonly sessionId: string }
	/** Read an older page from the server (`ChatStore.loadMore`). */
	| { readonly type: "load.start"; readonly sessionId: string; readonly attempt: number }
	| { readonly type: "load.abort" }
	| { readonly type: "cooldown.start"; readonly attempt: number }
	| { readonly type: "cooldown.cancel" };

export interface HistoryTransition {
	readonly state: HistoryState;
	readonly effects: readonly HistoryEffect[];
}

type Active = Exclude<HistoryState, { readonly status: "inactive" }>;
type Sync = Extract<HistoryEvent, { type: "sync" }>;

const NO_EFFECTS: readonly HistoryEffect[] = Object.freeze([]);
const PROBE_CANCEL: readonly HistoryEffect[] = Object.freeze([{ type: "probe.cancel" }]);
const LOAD_ABORT: readonly HistoryEffect[] = Object.freeze([{ type: "load.abort" }]);
const COOLDOWN_CANCEL: readonly HistoryEffect[] = Object.freeze([{ type: "cooldown.cancel" }]);

export const SCROLL_TOP_EVENT: HistoryEvent = Object.freeze({ type: "scroll.top" });
export const FILL_REQUESTED_EVENT: HistoryEvent = Object.freeze({ type: "fill.requested" });
export const SEEK_REQUESTED_EVENT: HistoryEvent = Object.freeze({ type: "seek.requested" });

export const createHistoryState = (): HistoryState => ({ status: "inactive", attempt: 0 });

const changed = (
	state: HistoryState,
	effects: readonly HistoryEffect[] = NO_EFFECTS,
): HistoryTransition => ({
	state,
	effects,
});

const unchanged = (state: HistoryState): HistoryTransition => ({ state, effects: NO_EFFECTS });

/** Releases the work the state being left owns. */
function release(state: HistoryState): readonly HistoryEffect[] {
	if (state.status === "idle" && state.probe) return PROBE_CANCEL;
	if (state.status === "loading") return LOAD_ABORT;
	if (state.status === "failed" && state.coolingDown) return COOLDOWN_CANCEL;
	return NO_EFFECTS;
}

function probe(
	target: Target,
	attempt: number,
	kind: HistoryProbe,
	effects: readonly HistoryEffect[],
): HistoryTransition {
	return changed({ status: "idle", target, attempt, probe: kind }, [
		...effects,
		{ type: "probe.schedule", probe: kind, attempt },
	]);
}

/**
 * Shows more: the hidden messages first, at once, then a server page. A
 * reveal stays idle and checks the layout again on the next frame.
 */
function request(state: Active, following: boolean, released = release(state)): HistoryTransition {
	const attempt = state.attempt + 1;
	const { target } = state;
	if (target.hidden > 0) {
		return probe(target, attempt, following ? "fill" : "top", [
			...released,
			{ type: "reveal", sessionId: target.sessionId },
		]);
	}
	return changed({ status: "loading", target, attempt }, [
		...released,
		{ type: "load.start", sessionId: target.sessionId, attempt },
	]);
}

function deactivate(state: HistoryState): HistoryTransition {
	if (state.status === "inactive") return unchanged(state);
	return changed({ status: "inactive", attempt: state.attempt + 1 }, release(state));
}

const hasOlder = (event: Pick<Sync, "hidden" | "more">) => event.hidden > 0 || event.more;

function enter(target: Target, attempt: number, event: Sync, effects: readonly HistoryEffect[]) {
	if (!hasOlder(event)) return changed({ status: "exhausted", target, attempt }, effects);
	if (event.following) return probe(target, attempt, "fill", effects);
	return changed({ status: "idle", target, attempt }, effects);
}

function synced(state: HistoryState, event: Sync): HistoryTransition {
	if (!event.sessionId || !event.ready) return deactivate(state);
	const target: Target = { sessionId: event.sessionId, hidden: event.hidden };
	if (state.status === "inactive" || state.target.sessionId !== event.sessionId) {
		return enter(target, state.attempt + 1, event, release(state));
	}
	const sameTarget = state.target.hidden === event.hidden ? state.target : target;
	// The store publishes a page before its request settles; `page.loaded` reads it.
	if (state.status === "loading") {
		return sameTarget === state.target
			? unchanged(state)
			: changed({ ...state, target: sameTarget });
	}
	if (state.status === "exhausted") {
		if (!hasOlder(event)) {
			return state.stalled || sameTarget !== state.target
				? changed({ status: "exhausted", target: sameTarget, attempt: state.attempt })
				: unchanged(state);
		}
		// Hidden messages appeared, or a reload changed the oldest message a stalled page left.
		if (event.hidden > 0 || !state.stalled || state.stalled.oldest !== event.oldest) {
			return enter(sameTarget, state.attempt + 1, event, NO_EFFECTS);
		}
		return sameTarget === state.target
			? unchanged(state)
			: changed({ ...state, target: sameTarget });
	}
	if (!hasOlder(event)) {
		return changed(
			{ status: "exhausted", target: sameTarget, attempt: state.attempt + 1 },
			release(state),
		);
	}
	const updated = sameTarget === state.target ? state : { ...state, target: sameTarget };
	if (state.status === "failed" || !event.following || state.probe === "fill")
		return changed(updated);
	return probe(sameTarget, state.attempt + 1, "fill", release(state));
}

/** A detached reader near the top may ask for more. */
export const canRequestScrollPage = (state: HistoryState): boolean =>
	state.status === "idle" || (state.status === "failed" && !state.coolingDown);

/** A following view may check whether its content still leaves room for older messages. */
export const canRequestFillProbe = (state: HistoryState): boolean =>
	(state.status === "idle" && state.probe !== "fill") ||
	(state.status === "failed" && !state.coolingDown);

export function transitionHistory(state: HistoryState, event: HistoryEvent): HistoryTransition {
	if (event.type === "disposed") return deactivate(state);
	if (event.type === "sync") {
		const next = synced(state, event);
		return next.state === state && next.effects.length === 0 ? unchanged(state) : next;
	}
	if (state.status === "inactive") return unchanged(state);

	switch (event.type) {
		case "scroll.top":
			return canRequestScrollPage(state) ? request(state, false) : unchanged(state);
		case "seek.requested":
			return state.status === "idle" ? request(state, false) : unchanged(state);
		case "fill.requested":
			return canRequestFillProbe(state)
				? probe(state.target, state.attempt + 1, "fill", release(state))
				: unchanged(state);
		case "probe.settled":
			if (state.status !== "idle" || !state.probe || state.attempt !== event.attempt) {
				return unchanged(state);
			}
			// The probe already ran, so there is nothing to cancel.
			return event.load
				? request(state, state.probe === "fill", NO_EFFECTS)
				: changed({ status: "idle", target: state.target, attempt: state.attempt });
		case "cooldown.settled":
			if (state.status !== "failed" || !state.coolingDown || state.attempt !== event.attempt) {
				return unchanged(state);
			}
			// A short, following view can't scroll to retry, so it checks its fill once per cooldown.
			return event.following
				? probe(state.target, state.attempt + 1, "fill", NO_EFFECTS)
				: changed({ ...state, coolingDown: false });
	}

	if (state.status !== "loading" || state.attempt !== event.attempt) return unchanged(state);
	const attempt = state.attempt + 1;
	if (event.type === "page.loaded") {
		if (!event.more && state.target.hidden === 0) {
			return changed({ status: "exhausted", target: state.target, attempt });
		}
		if (event.oldest === event.previous) {
			return changed({
				status: "exhausted",
				target: state.target,
				attempt,
				stalled: { oldest: event.oldest },
			});
		}
		return probe(state.target, attempt, event.following ? "fill" : "top", NO_EFFECTS);
	}
	return changed({ status: "failed", target: state.target, attempt, coolingDown: true }, [
		...(event.type === "page.timed-out" ? LOAD_ABORT : NO_EFFECTS),
		{ type: "cooldown.start", attempt },
	]);
}
