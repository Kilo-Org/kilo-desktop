import type { SessionMessageIdle, SessionMessageInfo } from "@kilocode/client";

import { isToolRunning, type AssistantStep } from "./timeline-parts";

/*
 * Where one turn stands, as a pure state machine over its v2 steps. The
 * transcript reads it for what the live turn shows below its parts: the
 * "Considering next steps" indicator shows only while the turn is `working`
 * (live, between steps); every other live phase already has something on
 * screen saying what happens (a streaming reply, an activity row's live
 * label, the permission or question card, the delegation group).
 */

export type TurnPhase =
	/** Settled normally, or never ran. */
	| { readonly status: "idle" }
	/** Live, between steps: the model is deciding what to do next. */
	| { readonly status: "working" }
	/** The reply text is streaming. */
	| { readonly status: "streaming" }
	/** A tool call runs or reasoning streams; its activity row shows the live status. */
	| { readonly status: "acting" }
	/** A permission or question waits on the person. */
	| { readonly status: "awaiting-user" }
	/** Subagents own the work. */
	| { readonly status: "delegating" }
	/** The step failed and waits to try again: `attempt` counts tries, `at` is when the next starts. */
	| {
			readonly status: "retrying";
			readonly attempt: number;
			readonly at: number;
			readonly message: string;
	  }
	| { readonly status: "failed"; readonly message: string }
	/** The person stopped it. */
	| { readonly status: "interrupted" };

/** Everything a turn's phase is read from. */
export interface TurnPhaseEvent {
	readonly type: "observed";
	/** The turn runs: the session's latest turn while it runs, or while its subagents do. */
	readonly live: boolean;
	/** The turn's messages in order; its assistant steps and the `idle` that ended it count. */
	readonly messages: readonly SessionMessageInfo[];
	/** Permissions and questions waiting on the person. */
	readonly pendingUserInteractions: number;
	readonly activeSubagents: boolean;
}

export const IDLE_TURN_PHASE: TurnPhase = Object.freeze({ status: "idle" });
const WORKING: TurnPhase = Object.freeze({ status: "working" });
const STREAMING: TurnPhase = Object.freeze({ status: "streaming" });
const ACTING: TurnPhase = Object.freeze({ status: "acting" });
const AWAITING_USER: TurnPhase = Object.freeze({ status: "awaiting-user" });
const DELEGATING: TurnPhase = Object.freeze({ status: "delegating" });
const INTERRUPTED: TurnPhase = Object.freeze({ status: "interrupted" });

/** A tool call runs in any step, or the latest step is still writing reasoning. */
const hasInFlightActivity = (steps: readonly AssistantStep[]): boolean => {
	if (
		steps.some((step) => step.content.some((part) => part.type === "tool" && isToolRunning(part)))
	) {
		return true;
	}
	const latest = steps.at(-1);
	if (!latest || latest.time.completed) return false;
	const newest = latest.content.at(-1);
	return newest?.type === "reasoning" && !newest.time?.completed;
};

/**
 * The latest step is still emitting text: it has neither streamed nor
 * completed, and text is its newest content.
 */
const isStreamingText = (steps: readonly AssistantStep[]): boolean => {
	const latest = steps.at(-1);
	if (!latest || latest.time.streamed || latest.time.completed) return false;
	return latest.content.at(-1)?.type === "text";
};

function phaseOf(event: TurnPhaseEvent): TurnPhase {
	const steps = event.messages.filter(
		(message): message is AssistantStep => message.type === "assistant",
	);
	const idle = event.messages.findLast(
		(message): message is SessionMessageIdle => message.type === "idle",
	);
	const latest = steps.at(-1);
	if (!event.live) {
		const error = latest?.error ?? (idle?.outcome === "failed" ? idle.error : undefined);
		if (error) return { status: "failed", message: error.message };
		if (idle?.outcome === "interrupted" || (latest && !latest.time.completed)) return INTERRUPTED;
		return IDLE_TURN_PHASE;
	}
	if (event.pendingUserInteractions > 0) return AWAITING_USER;
	if (latest?.retry && !latest.time.completed) {
		return {
			status: "retrying",
			attempt: latest.retry.attempt,
			at: latest.retry.at,
			message: latest.retry.error.message,
		};
	}
	if (hasInFlightActivity(steps)) return ACTING;
	if (isStreamingText(steps)) return STREAMING;
	if (event.activeSubagents) return DELEGATING;
	return WORKING;
}

export function sameTurnPhase(left: TurnPhase, right: TurnPhase): boolean {
	if (left === right) return true;
	if (left.status === "retrying") {
		return (
			right.status === "retrying" &&
			left.attempt === right.attempt &&
			left.at === right.at &&
			left.message === right.message
		);
	}
	if (left.status === "failed") return right.status === "failed" && left.message === right.message;
	return left.status === right.status;
}

/** The turn's next phase; the same object while it stands where it did. */
export function transitionTurnPhase(state: TurnPhase, event: TurnPhaseEvent): TurnPhase {
	const next = phaseOf(event);
	return sameTurnPhase(state, next) ? state : next;
}

/** A turn's phase from scratch. */
export const turnPhaseOf = (event: Omit<TurnPhaseEvent, "type">): TurnPhase =>
	transitionTurnPhase(IDLE_TURN_PHASE, { type: "observed", ...event });

export interface TurnPhaseView {
	/** The model is producing this turn, so its content still changes. */
	readonly live: boolean;
	/** Show "Considering next steps": nothing else on screen says what happens. */
	readonly showsWorkingIndicator: boolean;
	/** The reply is not final yet, so it offers no Copy. */
	readonly hideCopy: boolean;
}

export function viewTurnPhase(state: TurnPhase): TurnPhaseView {
	const live =
		state.status !== "idle" && state.status !== "failed" && state.status !== "interrupted";
	return { live, showsWorkingIndicator: state.status === "working", hideCopy: live };
}
