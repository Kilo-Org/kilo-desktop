/*
 * When an activity disclosure (an activity group, or one kind's subgroup in
 * it) is open, as a pure state machine: React holds the state and runs the
 * timer the machine asks for, nothing else.
 *
 * - While something in it runs, it opens on its own (when what runs is worth
 *   showing: reasoning, or more than one call), and stays open for
 *   `AUTO_COLLAPSE_DELAY_MS` after it settles, so a finished step doesn't
 *   vanish the instant it ends.
 * - Progress only moves forward: once a later part has been live, an earlier
 *   one never becomes the live row again (`lastActive`).
 * - The label of the part that just settled holds for the same delay
 *   (`settlingStart`), even for a single call that never opened, so the
 *   trigger doesn't jump straight to its "N tools used" summary.
 * - The reader's toggle overrides all of it, for good.
 * - The state is plain data, so a windowed transcript keeps it in a
 *   `DisclosureMemory` while a row is scrolled away and restores it on
 *   remount; `collapseAt` is a time, so a collapse due while unmounted lands
 *   on remount.
 */

export const AUTO_COLLAPSE_DELAY_MS = 1600;

/**
 * The part that is live now, as positions within the disclosure: where its
 * run starts and ends (a subgroup passes its own position for both), and
 * whether it is worth opening for.
 */
export interface DisclosureCandidate {
	readonly start: number;
	readonly end: number;
	readonly expands: boolean;
}

export interface LastActive {
	/** The furthest position that has been live; -1 before anything was. */
	readonly furthest: number;
	readonly start: number | null;
	readonly expands: boolean;
}

export interface DisclosureState {
	/** What the reader chose; null until they toggle. */
	readonly manual: boolean | null;
	/** A part at or past `lastActive` is live. */
	readonly active: boolean;
	readonly lastActive: LastActive;
	/** Kept open by the live part, through the collapse delay. */
	readonly holdOpen: boolean;
	/** Keeps the settled part's label on the trigger, through the collapse delay. */
	readonly holdLabel: boolean;
	/** When the holds end; null when no collapse is due. */
	readonly collapseAt: number | null;
}

export type DisclosureEvent =
	/** What is live now (null for nothing), observed on every change. */
	| {
			readonly type: "observed";
			readonly now: number;
			readonly candidate: DisclosureCandidate | null;
	  }
	| { readonly type: "toggled"; readonly open: boolean }
	/** The scheduled collapse timer fired. */
	| { readonly type: "collapse.due"; readonly now: number }
	/** The disclosure (re)mounted with this state, e.g. restored from memory. */
	| { readonly type: "mounted"; readonly now: number };

export type DisclosureEffect =
	| { readonly type: "collapse.schedule"; readonly delay: number }
	| { readonly type: "collapse.cancel" };

export interface DisclosureTransition {
	readonly state: DisclosureState;
	readonly effects: readonly DisclosureEffect[];
}

const NO_EFFECTS: readonly DisclosureEffect[] = Object.freeze([]);
const CANCEL: readonly DisclosureEffect[] = Object.freeze([{ type: "collapse.cancel" }]);

const NOTHING_ACTIVE: LastActive = Object.freeze({ furthest: -1, start: null, expands: false });

export const INITIAL_DISCLOSURE: DisclosureState = Object.freeze({
	manual: null,
	active: false,
	lastActive: NOTHING_ACTIVE,
	holdOpen: false,
	holdLabel: false,
	collapseAt: null,
});

/** A disclosure that starts with what is live now. */
export function createDisclosureState(
	candidate: DisclosureCandidate | null = null,
): DisclosureState {
	return transitionDisclosure(INITIAL_DISCLOSURE, { type: "observed", now: 0, candidate }).state;
}

const unchanged = (state: DisclosureState): DisclosureTransition => ({
	state,
	effects: NO_EFFECTS,
});

const sameLastActive = (left: LastActive, right: LastActive) =>
	left.furthest === right.furthest && left.start === right.start && left.expands === right.expands;

const sameState = (left: DisclosureState, right: DisclosureState) =>
	left.manual === right.manual &&
	left.active === right.active &&
	sameLastActive(left.lastActive, right.lastActive) &&
	left.holdOpen === right.holdOpen &&
	left.holdLabel === right.holdLabel &&
	left.collapseAt === right.collapseAt;

const settle = (
	state: DisclosureState,
	next: DisclosureState,
	effects: readonly DisclosureEffect[],
) => (sameState(state, next) && effects.length === 0 ? unchanged(state) : { state: next, effects });

/** A hold follows the live part while its gate is open, and outlasts it until the collapse. */
const hold = (gate: boolean, active: boolean, held: boolean) => gate && (active || held);

function observed(
	state: DisclosureState,
	now: number,
	candidate: DisclosureCandidate | null,
): DisclosureTransition {
	const live = candidate && candidate.end >= state.lastActive.furthest ? candidate : null;
	const lastActive: LastActive = live
		? sameLastActive(state.lastActive, {
				furthest: live.end,
				start: live.start,
				expands: live.expands,
			})
			? state.lastActive
			: { furthest: live.end, start: live.start, expands: live.expands }
		: state.lastActive;
	const active = live !== null;
	const automatic = state.manual === null;
	const holdOpen = hold(automatic && lastActive.expands, active, state.holdOpen);
	const holdLabel = hold(automatic && lastActive.start !== null, active, state.holdLabel);
	const held = holdOpen || holdLabel;

	if (active || !held) {
		const next = { ...state, active, lastActive, holdOpen, holdLabel, collapseAt: null };
		return settle(state, next, state.collapseAt !== null ? CANCEL : NO_EFFECTS);
	}
	if (state.collapseAt !== null) {
		return settle(state, { ...state, active, lastActive, holdOpen, holdLabel }, NO_EFFECTS);
	}
	const next = {
		...state,
		active,
		lastActive,
		holdOpen,
		holdLabel,
		collapseAt: now + AUTO_COLLAPSE_DELAY_MS,
	};
	return { state: next, effects: [{ type: "collapse.schedule", delay: AUTO_COLLAPSE_DELAY_MS }] };
}

function collapse(state: DisclosureState, now: number): DisclosureTransition {
	if (state.collapseAt === null || state.active) return unchanged(state);
	if (now < state.collapseAt) {
		return { state, effects: [{ type: "collapse.schedule", delay: state.collapseAt - now }] };
	}
	return {
		state: { ...state, holdOpen: false, holdLabel: false, collapseAt: null },
		effects: NO_EFFECTS,
	};
}

export function transitionDisclosure(
	state: DisclosureState,
	event: DisclosureEvent,
): DisclosureTransition {
	switch (event.type) {
		case "observed":
			return observed(state, event.now, event.candidate);
		case "toggled": {
			const next = {
				...state,
				manual: event.open,
				holdOpen: false,
				holdLabel: false,
				collapseAt: null,
			};
			return settle(state, next, state.collapseAt !== null ? CANCEL : NO_EFFECTS);
		}
		case "collapse.due":
		case "mounted":
			return collapse(state, event.now);
	}
}

export interface DisclosureView {
	/** Whether the content shows. */
	readonly open: boolean;
	/** Something in it is live. */
	readonly live: boolean;
	/** The settled part whose label the trigger still shows; null when none. */
	readonly settlingStart: number | null;
	/** The furthest position that has been live, so earlier parts know they are done. */
	readonly progress: number;
}

export function viewDisclosure(state: DisclosureState): DisclosureView {
	return {
		open: state.manual ?? state.holdOpen,
		live: state.active,
		settlingStart: state.holdLabel && !state.active ? state.lastActive.start : null,
		progress: state.lastActive.furthest,
	};
}

/**
 * Disclosure states kept for a thread by disclosure id (a row key plus the
 * subgroup), so a row the windowed transcript unmounts comes back as the
 * reader left it.
 */
export type DisclosureMemory = Map<string, DisclosureState>;

export const createDisclosureMemory = (): DisclosureMemory => new Map();
