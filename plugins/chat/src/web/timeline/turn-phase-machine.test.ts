import type { SessionMessageAssistant, SessionMessageInfo } from "@kilocode/client";
import { describe, expect, it } from "vitest";

import {
	assistant,
	idle,
	runningTool,
	streamingAssistant,
	text,
	tool,
	user,
} from "../runtime/store/test-fixtures";
import {
	IDLE_TURN_PHASE,
	transitionTurnPhase,
	turnPhaseOf,
	viewTurnPhase,
	type TurnPhase,
} from "./turn-phase-machine";

const reasoning = (value: string, completed = false) => ({
	type: "reasoning" as const,
	text: value,
	time: completed ? { created: 1, completed: 2 } : { created: 1 },
});

const facts = (
	messages: readonly SessionMessageInfo[],
	patch: Partial<Parameters<typeof turnPhaseOf>[0]> = {},
) => ({ live: true, messages, pendingUserInteractions: 0, activeSubagents: false, ...patch });

const phase = (
	messages: readonly SessionMessageInfo[],
	patch?: Partial<Parameters<typeof turnPhaseOf>[0]>,
) => turnPhaseOf(facts(messages, patch)).status;

const showsIndicator = (
	messages: readonly SessionMessageInfo[],
	patch?: Partial<Parameters<typeof turnPhaseOf>[0]>,
) => viewTurnPhase(turnPhaseOf(facts(messages, patch))).showsWorkingIndicator;

const streamed = (content: SessionMessageAssistant["content"]) =>
	assistant("msg_a", content, { time: { created: 1, streamed: 2 } });

describe("turn-phase-machine", () => {
	it("is working, showing the indicator, while the live turn is between steps", () => {
		expect(phase([user("msg_u")])).toBe("working");
		expect(phase([user("msg_u"), assistant("msg_a", [tool("read-1", "read")])])).toBe("working");
		expect(showsIndicator([user("msg_u")])).toBe(true);
	});

	it("is acting while a tool call runs, in any step", () => {
		expect(phase([streamingAssistant("msg_a", [runningTool("shell-1", "shell")])])).toBe("acting");
		expect(
			phase([
				assistant("msg_a", [runningTool("shell-1", "shell")]),
				streamingAssistant("msg_b", [tool("read-1", "read")]),
			]),
		).toBe("acting");
		expect(showsIndicator([streamingAssistant("msg_a", [runningTool("shell-1", "shell")])])).toBe(
			false,
		);
	});

	it("is acting while the latest step writes reasoning", () => {
		expect(phase([streamingAssistant("msg_a", [reasoning("hmm")])])).toBe("acting");
		expect(phase([streamingAssistant("msg_a", [reasoning("hmm", true)])])).toBe("working");
	});

	it("is streaming while the latest step is still emitting text", () => {
		expect(phase([user("msg_u"), streamingAssistant("msg_a", [text("Hel")])])).toBe("streaming");
		expect(showsIndicator([streamingAssistant("msg_a", [text("Hel")])])).toBe(false);
	});

	it("stops streaming once the step has streamed or completed, or its newest content is not text", () => {
		expect(phase([streamed([text("Hello")])])).toBe("working");
		expect(phase([assistant("msg_a", [text("Hello")])])).toBe("working");
		expect(
			phase([streamingAssistant("msg_a", [text("Let me look"), reasoning("hmm", true)])]),
		).toBe("working");
	});

	it("is delegating while subagents work", () => {
		expect(phase([assistant("msg_a", [text("Launched")])], { activeSubagents: true })).toBe(
			"delegating",
		);
		expect(showsIndicator([], { activeSubagents: true })).toBe(false);
	});

	it("awaits the person while a question or permission waits, before anything else", () => {
		expect(
			phase([streamingAssistant("msg_a", [runningTool("ask-1", "question")])], {
				pendingUserInteractions: 1,
			}),
		).toBe("awaiting-user");
		expect(showsIndicator([], { pendingUserInteractions: 2 })).toBe(false);
	});

	it("is retrying while the step waits to try again", () => {
		const retrying = streamingAssistant("msg_a");
		const step = {
			...retrying,
			retry: { attempt: 2, at: 99, error: { type: "api", message: "Overloaded" } },
		};
		expect(turnPhaseOf(facts([step]))).toEqual({
			status: "retrying",
			attempt: 2,
			at: 99,
			message: "Overloaded",
		});
		expect(viewTurnPhase(turnPhaseOf(facts([step])))).toMatchObject({
			live: true,
			showsWorkingIndicator: false,
		});
	});

	it("settles as idle, failed or interrupted", () => {
		expect(phase([assistant("msg_a", [text("Done")]), idle("msg_i")], { live: false })).toBe(
			"idle",
		);
		expect(phase([], { live: false })).toBe("idle");
		expect(
			turnPhaseOf(
				facts([assistant("msg_a", [], { error: { type: "api", message: "Rate limited" } })], {
					live: false,
				}),
			),
		).toEqual({ status: "failed", message: "Rate limited" });
		const failedIdle = { ...idle("msg_i", "failed"), error: { type: "api", message: "Gone" } };
		expect(turnPhaseOf(facts([assistant("msg_a"), failedIdle], { live: false }))).toEqual({
			status: "failed",
			message: "Gone",
		});
		expect(phase([assistant("msg_a"), idle("msg_i", "interrupted")], { live: false })).toBe(
			"interrupted",
		);
		expect(phase([streamingAssistant("msg_a", [text("Part")])], { live: false })).toBe(
			"interrupted",
		);
		for (const settled of ["idle", "failed", "interrupted"] as const) {
			const state = { status: settled, message: "x" } as TurnPhase;
			expect(viewTurnPhase(state)).toEqual({
				live: false,
				showsWorkingIndicator: false,
				hideCopy: false,
			});
		}
	});

	it("hands back the same state while the turn stands where it did", () => {
		const first = turnPhaseOf(facts([streamingAssistant("msg_a", [text("Hel")])]));
		const next = transitionTurnPhase(first, {
			type: "observed",
			...facts([streamingAssistant("msg_a", [text("Hello")])]),
		});
		expect(next).toBe(first);
		const failed = turnPhaseOf(
			facts([assistant("msg_a", [], { error: { type: "api", message: "A" } })], { live: false }),
		);
		expect(
			transitionTurnPhase(failed, {
				type: "observed",
				...facts([assistant("msg_b", [], { error: { type: "api", message: "A" } })], {
					live: false,
				}),
			}),
		).toBe(failed);
		expect(
			transitionTurnPhase(IDLE_TURN_PHASE, { type: "observed", ...facts([], { live: false }) }),
		).toBe(IDLE_TURN_PHASE);
	});
});
