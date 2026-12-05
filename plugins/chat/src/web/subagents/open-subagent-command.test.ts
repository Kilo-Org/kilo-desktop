import { describe, expect, it } from "vitest";

import { chatPaneObject, SUBAGENT_PANE_KIND, subagentPaneId } from "../../contracts";
import { subagentPaneOpenInput } from "./open-subagent-command";

describe("subagentPaneOpenInput", () => {
	it("opens the child chat's subagent pane, naming the chat that delegated it", () => {
		expect(
			subagentPaneOpenInput(
				{ workSessionId: "ws-1", chatId: "ses_child" },
				{ ses_child: { title: "Research York (@general)", parentId: "ses_root" } },
			),
		).toEqual({
			workSessionId: "ws-1",
			kind: SUBAGENT_PANE_KIND,
			paneId: subagentPaneId("ses_child"),
			title: "Research York (@general)",
			object: chatPaneObject("ses_child"),
			metadata: { chatId: "ses_root" },
		});
	});

	it("prefers the caller's title and opens a chat it doesn't know yet", () => {
		expect(
			subagentPaneOpenInput({ workSessionId: "ws-1", chatId: "ses_new", title: "Research" }, {}),
		).toMatchObject({ title: "Research", metadata: {} });
	});

	it("rejects arguments without a work session or chat", () => {
		expect(subagentPaneOpenInput({ chatId: "ses_child" }, {})).toBeNull();
		expect(subagentPaneOpenInput(undefined, {})).toBeNull();
	});
});
