// Scroll stickiness for the transcript. The states and the rule that only
// the reader's own upward input detaches are adapted from opencode desktop's
// timeline follow machine (packages/app/src/session/timeline/machine.ts,
// MIT, Copyright (c) 2025 opencode); see plugins/chat/THIRD_PARTY_NOTICES.md.

/*
 * Whether the transcript holds the newest content at the bottom of the view,
 * as a pure state machine; the scroller feeds it scroll facts and input and
 * acts on the state.
 *
 * - `following`: new content keeps the view at the end.
 * - `returning`: following, with a scroll to the end queued for the next
 *   frame (a jump to the bottom, a new prompt sent).
 * - `detached`: the view stays where the reader put it.
 * - `anchored`: a revealed element (a jumped-to turn, an opened tool call)
 *   keeps its place until the reader moves.
 *
 * Geometry alone can't tell the reader scrolling up from the virtualizer
 * compensating a row that grew above the view, so only upward movement under
 * a held pointer, or an upward wheel or key over overflowing content,
 * detaches. Following resumes by arriving at the end: scrolling there, or
 * the content shrinking under a view that was there.
 */

/** Distance from the end that still counts as at the end. */
export const END_EPSILON = 1;

/** A scroll range at or below this does not overflow. */
export const MIN_OVERFLOW = 1;

/** What an anchored view holds in place: a timeline row by key. */
export interface FollowAnchor {
	readonly key: string;
}

export type FollowState =
	| { readonly type: "following"; readonly pointer: boolean }
	| { readonly type: "returning"; readonly attempt: number; readonly pointer: boolean }
	| { readonly type: "detached"; readonly pointer: boolean }
	| { readonly type: "anchored"; readonly anchor: FollowAnchor };

export type FollowEvent =
	/** A programmatic jump to the end. */
	| { readonly type: "follow" }
	/** A scroll to the end is queued for the next frame. */
	| { readonly type: "return.start"; readonly attempt: number }
	/** The queued frame runs; only the current attempt resumes following. */
	| { readonly type: "return.run"; readonly attempt: number }
	/** Navigation that must keep the view where it is. */
	| { readonly type: "detach" }
	| { readonly type: "anchor"; readonly anchor: FollowAnchor }
	/** Wheel, scroll key or page key. */
	| { readonly type: "scroll.intent"; readonly upward: boolean; readonly overflow: boolean }
	| { readonly type: "pointer.down" }
	| { readonly type: "pointer.up" }
	/** The window blurred or the document hid while a pointer was held. */
	| { readonly type: "contact.lost" }
	| {
			readonly type: "scroll";
			readonly scrollTop: number;
			readonly previousTop: number;
			/** `scrollHeight - clientHeight` now and before. */
			readonly maxScroll: number;
			readonly previousMaxScroll: number;
	  };

const FOLLOWING: FollowState = Object.freeze({ type: "following", pointer: false });
const DETACHED: FollowState = Object.freeze({ type: "detached", pointer: false });

export const createFollowState = (): FollowState => FOLLOWING;

const following = (pointer: boolean): FollowState =>
	pointer ? { type: "following", pointer } : FOLLOWING;

const detached = (pointer: boolean): FollowState =>
	pointer ? { type: "detached", pointer } : DETACHED;

const withPointer = (
	state: Exclude<FollowState, { type: "anchored" }>,
	pointer: boolean,
): FollowState => {
	if (state.pointer === pointer) return state;
	if (state.type === "following") return following(pointer);
	if (state.type === "detached") return detached(pointer);
	return { ...state, pointer };
};

/** Only the reader's own input lets an anchor go. */
function fromAnchor(state: FollowState, event: FollowEvent): FollowState {
	if (event.type === "scroll.intent") return DETACHED;
	if (event.type === "pointer.down") return detached(true);
	return state;
}

function scrolled(
	state: Exclude<FollowState, { type: "anchored" }>,
	event: Extract<FollowEvent, { type: "scroll" }>,
): FollowState {
	const arrived =
		event.scrollTop > event.previousTop + END_EPSILON || event.maxScroll < event.previousMaxScroll;
	const movedUp = event.scrollTop < event.previousTop - END_EPSILON;
	const atEnd =
		(event.maxScroll <= MIN_OVERFLOW && event.previousMaxScroll > MIN_OVERFLOW) ||
		(arrived && event.maxScroll - event.scrollTop <= END_EPSILON);
	if (state.type !== "detached") return !atEnd && movedUp && state.pointer ? detached(true) : state;
	return atEnd ? following(state.pointer) : state;
}

/** The next state; the same object when nothing changes, so a steady scroll writes nothing. */
export function transitionFollow(state: FollowState, event: FollowEvent): FollowState {
	switch (event.type) {
		case "anchor":
			return { type: "anchored", anchor: event.anchor };
		case "return.start":
			return {
				type: "returning",
				attempt: event.attempt,
				pointer: state.type === "anchored" ? false : state.pointer,
			};
		case "return.run":
			return state.type === "returning" && state.attempt === event.attempt
				? following(state.pointer)
				: state;
		case "follow":
			if (state.type === "anchored") return FOLLOWING;
			return state.type === "detached" ? following(state.pointer) : state;
	}
	if (state.type === "anchored") return fromAnchor(state, event);
	switch (event.type) {
		case "detach":
			return state.type === "detached" ? state : detached(state.pointer);
		case "scroll.intent":
			return event.upward && event.overflow && state.type !== "detached"
				? detached(state.pointer)
				: state;
		case "pointer.down":
			return withPointer(state, true);
		case "pointer.up":
		case "contact.lost":
			return withPointer(state, false);
		case "scroll":
			return scrolled(state, event);
	}
}

/** New content should keep the view at the end. */
export const isFollowing = (state: FollowState): boolean =>
	state.type === "following" || state.type === "returning";

export const followAnchor = (state: FollowState): FollowAnchor | undefined =>
	state.type === "anchored" ? state.anchor : undefined;
