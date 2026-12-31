import type { OpenCodeServerMessage, OpenCodeThreadState } from "@assistant-ui/react-opencode";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type FakeMessage,
} from "../../test/fake-kilo-server";
import { resolveResumeTarget, resumeInterruptedSession, type ResumeGuards } from "./session-resume";

const IDLE_GUARDS: ResumeGuards = {
	hasActiveSubagents: false,
	hasPendingInteractions: false,
	hasTurnError: false,
};

function userMsg(
	id: string,
	parts: Record<string, unknown>[] = [{ id: `${id}_p`, type: "text", text: "Do the work" }],
	infoOverrides: Record<string, unknown> = {},
): OpenCodeServerMessage {
	return {
		id,
		info: {
			id,
			sessionID: "ses_1",
			role: "user",
			time: { created: 100 },
			agent: "code",
			model: { providerID: "kilo", modelID: "claude-sonnet" },
			...infoOverrides,
		} as OpenCodeServerMessage["info"],
		parts: parts as unknown as OpenCodeServerMessage["parts"],
		shadowParts: undefined,
	};
}

function assistantMsg(
	id: string,
	parentID: string,
	infoOverrides: Record<string, unknown> = {},
	parts: Record<string, unknown>[] = [{ id: `${id}_p`, type: "text", text: "Working..." }],
): OpenCodeServerMessage {
	return {
		id,
		info: {
			id,
			sessionID: "ses_1",
			role: "assistant",
			parentID,
			time: { created: 200 },
			providerID: "kilo",
			modelID: "claude-sonnet",
			mode: "code",
			agent: "code",
			path: { cwd: "/repo", root: "/repo" },
			cost: 0,
			tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
			...infoOverrides,
		} as OpenCodeServerMessage["info"],
		parts: parts as unknown as OpenCodeServerMessage["parts"],
		shadowParts: undefined,
	};
}

/** The message as Kilo stores an interrupted turn: no finish on its info. */
function unfinished(message: FakeMessage): FakeMessage {
	const { finish: _finish, ...info } = message.info;
	return { ...message, info };
}

function makeState(
	messages: OpenCodeServerMessage[],
	overrides: Partial<OpenCodeThreadState> = {},
): OpenCodeThreadState {
	const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
	return {
		sessionId: "ses_1",
		session: {
			id: "ses_1",
			slug: "ses_1",
			projectID: "proj_1",
			directory: "/repo",
			title: "Chat",
			version: "7.8.27",
			time: { created: 1, updated: 1 },
		} as OpenCodeThreadState["session"],
		sessionStatus: { type: "idle" },
		loadState: { type: "ready" },
		runState: { type: "idle" },
		messageOrder: messages.map((message) => message.id),
		messagesById,
		childSessionsById: {},
		pendingUserMessages: {},
		interactions: {
			permissions: { pending: {}, resolved: {} },
			questions: { pending: {}, answered: {}, rejected: {} },
		},
		unhandledEvents: [],
		sync: {},
		...overrides,
	};
}

afterEach(() => vi.unstubAllGlobals());

describe("resolveResumeTarget", () => {
	it("targets an unfinished assistant turn when the app closed mid-stream", () => {
		const state = makeState([userMsg("u1"), assistantMsg("a1", "u1")]);

		expect(resolveResumeTarget(state, IDLE_GUARDS)).toEqual({
			kind: "assistant",
			reason: "interrupted",
			sessionID: "ses_1",
			directory: "/repo",
			messageID: "a1",
			model: { providerID: "kilo", modelID: "claude-sonnet" },
		});
	});

	it("targets an assistant turn that stopped between tool-call steps", () => {
		const state = makeState([userMsg("u1"), assistantMsg("a1", "u1", { finish: "tool-calls" })]);

		expect(resolveResumeTarget(state, IDLE_GUARDS)).toEqual({
			kind: "assistant",
			reason: "interrupted",
			sessionID: "ses_1",
			directory: "/repo",
			messageID: "a1",
			model: { providerID: "kilo", modelID: "claude-sonnet" },
		});
	});

	it("targets an assistant turn aborted with MessageAbortedError as stopped", () => {
		const state = makeState([
			userMsg("u1"),
			assistantMsg("a1", "u1", {
				finish: "stop",
				error: { name: "MessageAbortedError", data: { message: "Aborted" } },
			}),
		]);

		expect(resolveResumeTarget(state, IDLE_GUARDS)).toEqual({
			kind: "assistant",
			reason: "stopped",
			sessionID: "ses_1",
			directory: "/repo",
			messageID: "a1",
			model: { providerID: "kilo", modelID: "claude-sonnet" },
		});
	});

	it("targets a trailing unanswered user turn when no assistant reply exists yet", () => {
		const state = makeState([
			userMsg("u1", [{ id: "u1_p", type: "text", text: "Start the refactor" }], {
				agent: "plan",
				model: { providerID: "acme", modelID: "deep-2", variant: "high" },
				system: "Follow workspace rules",
			}),
		]);

		expect(resolveResumeTarget(state, IDLE_GUARDS)).toEqual({
			kind: "user",
			reason: "interrupted",
			sessionID: "ses_1",
			directory: "/repo",
			messageID: "u1",
			agent: "plan",
			model: { providerID: "acme", modelID: "deep-2" },
			variant: "high",
			system: "Follow workspace rules",
		});
	});

	it("does not offer an unanswered prompt Kilo reported as failed, which would fail the same way", () => {
		const failedPrompt = makeState([userMsg("u1")]);
		expect(
			resolveResumeTarget(failedPrompt, { ...IDLE_GUARDS, hasTurnError: true }),
		).toBeUndefined();

		// An assistant turn carries its own error, so a chat-level error alone keeps it resumable.
		const interrupted = makeState([userMsg("u1"), assistantMsg("a1", "u1")]);
		expect(resolveResumeTarget(interrupted, { ...IDLE_GUARDS, hasTurnError: true })).toMatchObject({
			kind: "assistant",
			messageID: "a1",
		});
	});

	it("resumes the turn behind a background result nothing has answered, as the server does", () => {
		const backgroundNote = {
			id: "b1_p",
			type: "text",
			text: "Background job finished",
			synthetic: true,
			metadata: { background: true },
		};

		// The wake-up note is not the prompt: the interrupted reply behind it is the target.
		const unfinished = makeState([
			userMsg("u1"),
			assistantMsg("a1", "u1"),
			userMsg("b1", [backgroundNote]),
		]);
		expect(resolveResumeTarget(unfinished, IDLE_GUARDS)).toMatchObject({
			kind: "assistant",
			messageID: "a1",
		});

		// Answered, the note stays in the transcript, so the reply to it is the target.
		const answered = makeState([
			userMsg("u1"),
			assistantMsg("a1", "u1", { finish: "stop" }),
			userMsg("b1", [backgroundNote]),
			assistantMsg("a2", "b1"),
		]);
		expect(resolveResumeTarget(answered, IDLE_GUARDS)).toMatchObject({
			kind: "assistant",
			messageID: "a2",
		});
	});

	it("returns undefined for completed, non-abort-errored, plan_exit, summary, and subtask turns", () => {
		const completed = makeState([userMsg("u1"), assistantMsg("a1", "u1", { finish: "stop" })]);
		expect(resolveResumeTarget(completed, IDLE_GUARDS)).toBeUndefined();

		const apiError = makeState([
			userMsg("u1"),
			assistantMsg("a1", "u1", {
				error: { name: "APIError", data: { message: "Rate limited" } },
			}),
		]);
		expect(resolveResumeTarget(apiError, IDLE_GUARDS)).toBeUndefined();

		const planExit = makeState([
			userMsg("u1"),
			assistantMsg("a1", "u1", { finish: "tool-calls" }, [
				{
					id: "p1",
					type: "tool",
					tool: "plan_exit",
					state: { status: "completed", input: {}, output: "Plan ready" },
				},
			]),
		]);
		expect(resolveResumeTarget(planExit, IDLE_GUARDS)).toBeUndefined();

		const summary = makeState([userMsg("u1"), assistantMsg("a1", "u1", { summary: true })]);
		expect(resolveResumeTarget(summary, IDLE_GUARDS)).toBeUndefined();

		const subtask = makeState([
			userMsg("u1", [{ id: "p1", type: "subtask", prompt: "child" }]),
			assistantMsg("a1", "u1"),
		]);
		expect(resolveResumeTarget(subtask, IDLE_GUARDS)).toBeUndefined();

		const compaction = makeState([
			userMsg("u1", [{ id: "p1", type: "compaction", auto: true }]),
			assistantMsg("a1", "u1"),
		]);
		expect(resolveResumeTarget(compaction, IDLE_GUARDS)).toBeUndefined();

		const mismatchedParent = makeState([userMsg("u1"), assistantMsg("a1", "u_other")]);
		expect(resolveResumeTarget(mismatchedParent, IDLE_GUARDS)).toBeUndefined();

		const backgroundUser = makeState([
			userMsg("u1", [
				{
					id: "p1",
					type: "text",
					text: "Background job finished",
					synthetic: true,
					metadata: { background: true },
				},
			]),
		]);
		expect(resolveResumeTarget(backgroundUser, IDLE_GUARDS)).toBeUndefined();

		const emptyUser = makeState([userMsg("u1", [{ id: "p1", type: "text", text: "   " }])]);
		expect(resolveResumeTarget(emptyUser, IDLE_GUARDS)).toBeUndefined();

		const ignoredOnly = makeState([
			userMsg("u1", [{ id: "p1", type: "text", text: "Attached context", ignored: true }]),
		]);
		expect(resolveResumeTarget(ignoredOnly, IDLE_GUARDS)).toBeUndefined();

		// The server's continuation guard continues only an unset or "tool-calls" finish.
		const unknownFinish = makeState([
			userMsg("u1"),
			assistantMsg("a1", "u1", { finish: "unknown" }),
		]);
		expect(resolveResumeTarget(unknownFinish, IDLE_GUARDS)).toBeUndefined();
	});

	it("returns undefined while loading, busy, syncing status, reverting, archived, or blocked", () => {
		const interrupted = [userMsg("u1"), assistantMsg("a1", "u1")];

		expect(resolveResumeTarget(undefined, IDLE_GUARDS)).toBeUndefined();
		expect(
			resolveResumeTarget(makeState(interrupted), { ...IDLE_GUARDS, hasActiveSubagents: true }),
		).toBeUndefined();
		expect(
			resolveResumeTarget(makeState(interrupted), {
				...IDLE_GUARDS,
				hasPendingInteractions: true,
			}),
		).toBeUndefined();
		expect(
			resolveResumeTarget(makeState(interrupted, { loadState: { type: "loading" } }), IDLE_GUARDS),
		).toBeUndefined();
		expect(
			resolveResumeTarget(makeState(interrupted, { sessionStatus: null }), IDLE_GUARDS),
		).toBeUndefined();
		expect(
			resolveResumeTarget(makeState(interrupted, { sessionStatus: { type: "busy" } }), IDLE_GUARDS),
		).toBeUndefined();
		expect(
			resolveResumeTarget(makeState(interrupted, { runState: { type: "streaming" } }), IDLE_GUARDS),
		).toBeUndefined();
		expect(
			resolveResumeTarget(
				makeState(interrupted, {
					pendingUserMessages: {
						p1: {
							clientId: "p1",
							sessionId: "ses_1",
							createdAt: 300,
							parentId: null,
							sourceId: null,
							runConfig: {},
							contentText: "hello",
							parts: [],
							status: "pending",
						},
					},
				}),
				IDLE_GUARDS,
			),
		).toBeUndefined();

		const base = makeState(interrupted);
		expect(
			resolveResumeTarget(
				{ ...base, session: { ...base.session!, revert: { messageID: "u1" } } },
				IDLE_GUARDS,
			),
		).toBeUndefined();
		expect(
			resolveResumeTarget(
				{ ...base, session: { ...base.session!, time: { created: 1, updated: 1, archived: 2 } } },
				IDLE_GUARDS,
			),
		).toBeUndefined();
	});
});

describe("resolveResumeTarget model", () => {
	it("resumes on the last user message's model, as the loop does", () => {
		const state = makeState([
			userMsg("u1", undefined, { model: { providerID: "acme", modelID: "user-choice" } }),
			assistantMsg("a1", "u1", { providerID: "kilo", modelID: "served-model" }),
		]);
		expect(resolveResumeTarget(state, IDLE_GUARDS)).toMatchObject({
			kind: "assistant",
			model: { providerID: "acme", modelID: "user-choice" },
		});
	});
});

describe("resumeInterruptedSession", () => {
	it("resumes an interrupted assistant turn via kilocode.resumeSession and warms MCP first", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "s1",
			directory: "/repo-resume",
			title: "Chat",
			messages: [
				userMessage("s1", "msg_u1", "Do the work"),
				// Interrupted: no finish, so the server resumes it.
				unfinished(
					assistantMessage("s1", "msg_a1", "msg_u1", [
						{ type: "text", text: "Started...", time: { start: 1, end: 2 } },
					]),
				),
			],
		});
		server.install();

		await resumeInterruptedSession({
			connection: server.connection,
			target: {
				kind: "assistant",
				reason: "interrupted",
				sessionID: "s1",
				directory: "/repo-resume",
				messageID: "msg_a1",
			},
		});

		const [request] = server.requestsTo("POST", "/kilocode/session/s1/resume");
		expect(request?.directory).toBe("/repo-resume");
		expect(request?.body).toEqual({
			messageID: "msg_a1",
			snapshotInitialization: "wait",
		});

		const sent = server.requests
			.filter((entry) => entry.directory === "/repo-resume")
			.map((entry) => `${entry.method} ${entry.path}`);
		expect(sent.indexOf("GET /mcp")).toBeGreaterThanOrEqual(0);
		expect(sent.indexOf("GET /mcp")).toBeLessThan(sent.indexOf("POST /kilocode/session/s1/resume"));
	});

	it("resumes a trailing unanswered user turn in place via promptAsync and warms MCP first", async () => {
		const server = new FakeKiloServer();
		server.addChat({ id: "s2", directory: "/repo-user-resume", title: "Chat" });
		server.install();

		await resumeInterruptedSession({
			connection: server.connection,
			target: {
				kind: "user",
				reason: "interrupted",
				sessionID: "s2",
				directory: "/repo-user-resume",
				messageID: "msg_u1",
				agent: "code",
				model: { providerID: "acme", modelID: "fast-1" },
				variant: "high",
				system: "Workspace system prompt",
			},
		});

		const [request] = server.requestsTo("POST", "/session/s2/prompt_async");
		expect(request?.directory).toBe("/repo-user-resume");
		expect(request?.body).toEqual({
			messageID: "msg_u1",
			parts: [],
			agent: "code",
			model: { providerID: "acme", modelID: "fast-1" },
			variant: "high",
			system: "Workspace system prompt",
			snapshotInitialization: "wait",
		});

		const sent = server.requests
			.filter((entry) => entry.directory === "/repo-user-resume")
			.map((entry) => `${entry.method} ${entry.path}`);
		expect(sent.indexOf("GET /mcp")).toBeGreaterThanOrEqual(0);
		expect(sent.indexOf("GET /mcp")).toBeLessThan(sent.indexOf("POST /session/s2/prompt_async"));
	});

	it("throws with the server's message when the resume names a turn it will not continue", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "s3",
			directory: "/repo-fail",
			title: "Chat",
			messages: [
				userMessage("s3", "msg_u1", "Do the work"),
				assistantMessage("s3", "msg_a1", "msg_u1", [
					{ type: "text", text: "Done.", time: { start: 1, end: 2 } },
				]),
			],
		});
		server.install();

		await expect(
			resumeInterruptedSession({
				connection: server.connection,
				target: {
					kind: "assistant",
					reason: "stopped",
					sessionID: "s3",
					directory: "/repo-fail",
					messageID: "msg_stale",
				},
			}),
		).rejects.toThrow("This session cannot be resumed in its current state.");
	});

	it("throws with the server's message when resume fails", async () => {
		const server = new FakeKiloServer();
		server.addChat({ id: "s4", directory: "/repo-broken", title: "Chat" });
		server.resumeError = { status: 500, message: "The session store is unavailable" };
		server.install();

		await expect(
			resumeInterruptedSession({
				connection: server.connection,
				target: {
					kind: "assistant",
					reason: "stopped",
					sessionID: "s4",
					directory: "/repo-broken",
					messageID: "msg_a1",
				},
			}),
		).rejects.toThrow("The session store is unavailable");
	});
});
