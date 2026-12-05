import { describe, expect, it } from "vitest";
import type { FormInfo, PermissionRequest } from "@kilocode/client";

import { assistantMessage, session as sessionInfo, tool } from "../../test/kilo2/fixtures";
import { createChatSession } from "../runtime/store/chat-store";
import type { SessionTree } from "../runtime/store/session-tree";
import {
	collectPendingInteractions,
	resolveToolCallStatus,
	subagentOriginOf,
} from "./pending-interactions";

const permission = (id: string, sessionID: string): PermissionRequest => ({
	id,
	sessionID,
	action: "shell",
	resources: [],
	metadata: {},
});

const question = (id: string, sessionID: string): FormInfo => ({
	id,
	sessionID,
	title: "Questions",
	metadata: { kind: "question" },
	fields: [{ key: "q0", title: "Pick", type: "string" }] as never,
});

const subagentCall = (childSessionId: string, description: string) => {
	const call = tool("subagent", { agent: "explore", description, prompt: "Go" }, "done");
	return { ...call, state: { ...call.state, metadata: { sessionID: childSessionId } } };
};

const session = (
	sessionId: string,
	{
		permissions = [],
		questions = [],
		children = [],
		subagentCalls = {},
	}: {
		permissions?: PermissionRequest[];
		questions?: FormInfo[];
		children?: SessionTree[];
		subagentCalls?: Record<string, string>;
	} = {},
): SessionTree => {
	const base = createChatSession(sessionId);
	const calls = Object.entries(subagentCalls).map(([childSessionId, description]) =>
		subagentCall(childSessionId, description),
	);
	return {
		session: {
			...base,
			messages: calls.length > 0 ? [assistantMessage(calls)] : [],
			interactions: {
				...base.interactions,
				permissions: {
					...base.interactions.permissions,
					pending: Object.fromEntries(permissions.map((request) => [request.id, request])),
				},
				questions: {
					...base.interactions.questions,
					pending: Object.fromEntries(questions.map((form) => [form.id, form])),
				},
			},
		},
		children,
	};
};

describe("collectPendingInteractions", () => {
	const tree = () =>
		session("root", {
			permissions: [permission("per_3", "root")],
			subagentCalls: { child: "Explore the repo" },
			children: [
				session("child", {
					permissions: [permission("per_2", "child")],
					subagentCalls: { grandchild: "List scoped dirs" },
					children: [
						session("grandchild", {
							questions: [question("frm_1", "grandchild")],
						}),
					],
				}),
			],
		});

	it("collects the whole family oldest-first (by id) with subagent titles", () => {
		const interactions = collectPendingInteractions({ tree: tree() });

		expect(interactions.rootSessionId).toBe("root");
		expect(interactions.permissions.map((request) => request.id)).toEqual(["per_2", "per_3"]);
		expect(interactions.questions.map((form) => form.id)).toEqual(["frm_1"]);
		expect(subagentOriginOf(interactions, "root")).toBeUndefined();
		expect(subagentOriginOf(interactions, "child")).toEqual({ title: "Explore the repo" });
		expect(subagentOriginOf(interactions, "grandchild")).toEqual({ title: "List scoped dirs" });
	});

	it("falls back to the child session's title when no subagent call names it", () => {
		const child = session("child", { permissions: [permission("per_1", "child")] });
		const titled = {
			...child,
			session: { ...child.session, info: sessionInfo("child", { title: "Child session" }) },
		};
		const interactions = collectPendingInteractions({
			tree: session("root", { children: [titled] }),
		});
		expect(subagentOriginOf(interactions, "child")).toEqual({ title: "Child session" });
	});

	it("narrows to one subagent's subtree", () => {
		const interactions = collectPendingInteractions({
			tree: tree(),
			scopeSessionId: "child",
		});

		expect(interactions.permissions.map((request) => request.id)).toEqual(["per_2"]);
		expect(interactions.questions.map((form) => form.id)).toEqual(["frm_1"]);
		expect(subagentOriginOf(interactions, "child")).toEqual({ title: "Explore the repo" });
	});

	it("returns nothing for an unknown scope or missing state", () => {
		expect(
			collectPendingInteractions({ tree: tree(), scopeSessionId: "missing" }).permissions,
		).toEqual([]);
		expect(collectPendingInteractions({ tree: undefined }).permissions).toEqual([]);
	});
});

describe("resolveToolCallStatus", () => {
	const requiresAction = { type: "requires-action", reason: "tool-calls" } as const;

	it("turns requires-action into running when no visible prompts exist", () => {
		expect(
			resolveToolCallStatus(requiresAction, "call-1", { permissions: [], questions: [] }),
		).toEqual({ type: "running" });
	});

	it("keeps requires-action only for the tool call that owns a visible prompt", () => {
		const forCallTwo: PermissionRequest = {
			...permission("per_2", "root"),
			source: { type: "tool", messageID: "msg-1", id: "call-2" },
		};
		const interactions = { permissions: [forCallTwo], questions: [] };

		expect(resolveToolCallStatus(requiresAction, "call-1", interactions)).toEqual({
			type: "running",
		});
		expect(resolveToolCallStatus(requiresAction, "call-2", interactions)).toBe(requiresAction);
	});

	it("keeps requires-action when an unattributed prompt is on the active session, not on a subagent", () => {
		expect(
			resolveToolCallStatus(requiresAction, "call-1", {
				activeSessionId: "root",
				permissions: [permission("per_unscoped_root", "root")],
				questions: [],
			}),
		).toBe(requiresAction);
		expect(
			resolveToolCallStatus(requiresAction, "call-1", {
				activeSessionId: "root",
				permissions: [permission("per_unscoped_child", "child")],
				questions: [],
			}),
		).toEqual({ type: "running" });
		expect(resolveToolCallStatus(requiresAction, "call-1", null)).toBe(requiresAction);
	});

	it("leaves non-requires-action statuses untouched", () => {
		const complete = { type: "complete" } as const;
		expect(resolveToolCallStatus(complete, "call-1", { permissions: [], questions: [] })).toBe(
			complete,
		);
	});
});
