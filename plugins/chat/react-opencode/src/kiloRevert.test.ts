import type { SessionRevert } from "@kilocode/client";
import { describe, expect, it } from "vitest";

import { projectOpenCodeThreadMessages, visibleMessages } from "./openCodeMessageProjection";
import { assistant, session, SESSION_ID, text, threadState, user } from "./testUtils";

/*
 * Revert (requirement R5 in docs/kilo-v2.md): a staged revert
 * (`session.revert.stage`) hides its boundary message and everything after
 * it until it is cleared (`session.revert.clear`) or committed by the next
 * prompt. (kilo.chat's ChatStore applies the staged revert; see its tests.)
 */

const transcript = [
	user("msg_1", "first"),
	assistant("msg_2", [text("answer one")]),
	user("msg_3", "second"),
	assistant("msg_4", [text("answer two")]),
];

const projectedIds = (revert?: SessionRevert) =>
	projectOpenCodeThreadMessages(
		threadState(transcript, { session: session(SESSION_ID, revert ? { revert } : {}) }),
	).map((message) => message.id);

describe("projectOpenCodeThreadMessages revert filtering", () => {
	it("hides the boundary message and everything after it while a revert is staged", () => {
		expect(projectedIds({ messageID: "msg_3" })).toEqual(["msg_1", "msg_2"]);
	});

	it("projects every message when no revert is staged", () => {
		expect(projectedIds()).toEqual(["msg_1", "msg_2", "msg_3", "msg_4"]);
		expect(
			projectOpenCodeThreadMessages(threadState(transcript, { session: null })).map(
				(message) => message.id,
			),
		).toEqual(["msg_1", "msg_2", "msg_3", "msg_4"]);
	});

	it("cuts by transcript position, not by id order", () => {
		const state = threadState([user("msg_z"), user("msg_a"), user("msg_m")], {
			session: session(SESSION_ID, { revert: { messageID: "msg_a" } }),
		});

		expect(visibleMessages(state).map((message) => message.id)).toEqual(["msg_z"]);
	});

	it("hides nothing for a boundary the transcript doesn't hold (the loader loads up to it)", () => {
		expect(projectedIds({ messageID: "msg_missing" })).toEqual([
			"msg_1",
			"msg_2",
			"msg_3",
			"msg_4",
		]);
	});

	it("does not leak post-boundary steps into the turn before it", () => {
		const state = threadState(
			[assistant("msg_1", [text("answer one")]), assistant("msg_2", [text("hidden")])],
			{ session: session(SESSION_ID, { revert: { messageID: "msg_2" } }) },
		);

		const projected = projectOpenCodeThreadMessages(state);

		expect(projected).toHaveLength(1);
		const content = projected[0]?.content;
		expect(
			Array.isArray(content) ? content.filter((part) => part.type === "text") : content,
		).toEqual([{ type: "text", text: "answer one" }]);
	});
});
