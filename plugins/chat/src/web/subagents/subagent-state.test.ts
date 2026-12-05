import { describe, expect, it } from "vitest";

import {
	assistantMessage,
	permissionRequest,
	questionForm,
	tool,
	userMessage,
} from "../../test/kilo2/fixtures";
import {
	delegationStatus,
	subagentAgent,
	subagentCallForChild,
	subagentDisplayStatus,
	subagentTaskTitle,
	subagentTranscriptState,
} from "./subagent-state";
import { createChatSession } from "../runtime/store/chat-store";
import type { SessionTree } from "../runtime/store/session-tree";
import type { ChatSession, LoadState } from "../runtime/store/types";

const subagentCall = (childSessionId: string | undefined, input: Record<string, unknown>) => {
	const call = tool("subagent", input, "done");
	return childSessionId
		? { ...call, state: { ...call.state, metadata: { sessionID: childSessionId } } }
		: call;
};

describe("subagent state", () => {
	it("reads a delegation's title and agent from the subagent call's input", () => {
		const call = subagentCall("ses_child", {
			agent: "code-reviewer",
			description: "  Review   the diff ",
			prompt: "Look at everything",
		});
		expect(subagentTaskTitle(call)).toBe("Review the diff");
		expect(subagentAgent(call)).toBe("code-reviewer");
		expect(subagentTaskTitle(subagentCall("ses_child", { prompt: "Only a prompt" }))).toBe(
			"Only a prompt",
		);
	});

	it("finds the subagent call that runs a child session", () => {
		const call = subagentCall("ses_child", { agent: "explore", description: "Explore" });
		const messages = [
			userMessage("go"),
			assistantMessage([tool("read", { path: "a.ts" }), subagentCall(undefined, {}), call]),
		];
		expect(subagentCallForChild(messages, "ses_child")).toBe(call);
		expect(subagentCallForChild(messages, "ses_other")).toBeUndefined();
	});

	it("shows a child only once it loaded and its delegating chat runs it", () => {
		const ready = { type: "ready" as const };
		const loading = { type: "loading" as const };
		const failed = { type: "error" as const, error: new Error("failed") };
		const state = (child: LoadState, parent: LoadState | undefined, delegated: boolean) =>
			subagentTranscriptState({ child, parent, delegated });

		expect(state(ready, ready, true)).toBe("ready");
		expect(state(loading, ready, true)).toBe("loading");
		expect(state(ready, loading, false)).toBe("loading");
		expect(state(ready, ready, false)).toBe("unavailable");
		expect(state(failed, ready, true)).toBe("unavailable");
		expect(state(ready, failed, true)).toBe("unavailable");
		expect(state(ready, undefined, false)).toBe("ready");
	});

	it("prefers live child lifecycle over the parent tool status", () => {
		const child = createChatSession("child");
		const tree = (session: ChatSession, children: readonly SessionTree[] = []): SessionTree => ({
			session,
			children,
		});
		const withStatus = (patch: Partial<ChatSession["status"]>): ChatSession => ({
			...child,
			status: { ...child.status, ...patch },
		});
		expect(subagentDisplayStatus(tree(withStatus({ running: true })), { type: "complete" })).toBe(
			"working",
		);
		expect(
			subagentDisplayStatus(
				tree({
					...child,
					interactions: {
						...child.interactions,
						permissions: {
							...child.interactions.permissions,
							pending: { per_1: permissionRequest("child", { action: "shell" }) },
						},
					},
				}),
				{ type: "complete" },
			),
		).toBe("waiting");
		const form = questionForm("grandchild", [{ question: "Which?", header: "Pick", options: [] }]);
		const grandchild = tree({
			...createChatSession("grandchild"),
			interactions: {
				...child.interactions,
				questions: { ...child.interactions.questions, pending: { [form.id]: form } },
			},
		});
		expect(subagentDisplayStatus(tree(withStatus({ running: true }), [grandchild]))).toBe(
			"waiting",
		);
		expect(subagentDisplayStatus(undefined, { type: "incomplete", reason: "cancelled" })).toBe(
			"cancelled",
		);
		expect(
			subagentDisplayStatus(tree(withStatus({ runState: { type: "cancelling" } })), {
				type: "incomplete",
				reason: "cancelled",
			}),
		).toBe("working");
	});

	it("does not wait on a permission auto-approve is about to answer", () => {
		const base = createChatSession("child");
		const runningChild: ChatSession = {
			...base,
			status: { ...base.status, running: true },
			interactions: {
				...base.interactions,
				permissions: {
					...base.interactions.permissions,
					pending: { per_1: permissionRequest("child", { id: "per_1", action: "shell" }) },
				},
			},
		};
		const child = { session: runningChild, children: [] };
		expect(subagentDisplayStatus(child, undefined, () => false)).toBe("working");
		expect(subagentDisplayStatus(child, undefined, (id) => id === "per_1")).toBe("waiting");
		const form = questionForm("child", [{ question: "Which?", header: "Pick", options: [] }]);
		const asking = {
			session: {
				...runningChild,
				interactions: {
					...runningChild.interactions,
					questions: { ...runningChild.interactions.questions, pending: { [form.id]: form } },
				},
			},
			children: [],
		};
		expect(subagentDisplayStatus(asking, undefined, () => false)).toBe("waiting");
	});
});

describe("delegationStatus", () => {
	it("follows the live child while it runs, even after its subagent call returned", () => {
		expect(delegationStatus("working", { type: "complete" })).toBe("working");
		expect(delegationStatus("waiting", { type: "complete" })).toBe("waiting");
	});

	it("reports how the subagent call ended once the child settles", () => {
		expect(delegationStatus("done", { type: "incomplete", reason: "cancelled" })).toBe("cancelled");
		expect(delegationStatus("done", { type: "incomplete", reason: "error" })).toBe("failed");
		expect(delegationStatus("done", { type: "complete" })).toBe("done");
	});

	it("falls back to the subagent call before the child session is known", () => {
		expect(delegationStatus(undefined, { type: "running" })).toBe("working");
		expect(delegationStatus(undefined, { type: "complete" })).toBe("done");
	});
});
