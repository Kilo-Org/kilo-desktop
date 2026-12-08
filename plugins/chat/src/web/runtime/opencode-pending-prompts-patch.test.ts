import { OpenCodeThreadController, type OpenCodeServerEvent } from "@assistant-ui/react-opencode";
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import { describe, expect, it, vi } from "vitest";

/*
 * Pending prompts in the pnpm patch (plugins/chat/patches/
 * @assistant-ui__react-opencode@0.2.17.patch): a thread that attaches after a
 * permission or question was raised must read the pending lists back, the way
 * it already does after a stream reconnect. A subagent thread is only attached
 * while its delegation is in view, so a prompt raised meanwhile would otherwise
 * never reach its state.
 */

type Listener = (event: OpenCodeServerEvent) => void;

const permission = (sessionID: string, id = "per_1") => ({
	id,
	sessionID,
	permission: "bash",
	patterns: [],
	metadata: {},
	always: [],
});

const question = (sessionID: string, id = "que_1") => ({
	id,
	sessionID,
	questions: [],
});

function setup(sessionId = "ses_1") {
	const listeners = new Set<Listener>();
	const permissions = vi.fn().mockResolvedValue({ data: [] });
	const questions = vi.fn().mockResolvedValue({ data: [] });
	const permissionReply = vi.fn().mockResolvedValue({ data: {} });
	const questionReply = vi.fn().mockResolvedValue({ data: {} });
	const questionReject = vi.fn().mockResolvedValue({ data: {} });
	const client = {
		session: {
			get: vi.fn().mockResolvedValue({ data: { id: sessionId } }),
			messages: vi.fn().mockResolvedValue({ data: [] }),
			status: vi.fn().mockResolvedValue({ data: {} }),
		},
		permission: { list: permissions, reply: permissionReply },
		question: { list: questions, reply: questionReply, reject: questionReject },
	} as never as OpencodeClient;
	const eventSource = () => ({
		subscribe: (listener: Listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	});
	const controllerFor = (id = sessionId) => new OpenCodeThreadController(client, eventSource, id);
	const controller = controllerFor();
	const emit = (event: Partial<OpenCodeServerEvent>) => {
		for (const listener of [...listeners]) listener(event as OpenCodeServerEvent);
	};
	return {
		controller,
		controllerFor,
		permissions,
		questions,
		permissionReply,
		questionReply,
		questionReject,
		emit,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

const asChild = (controller: OpenCodeThreadController) => {
	(controller as unknown as { isChildSession: boolean }).isChildSession = true;
};

describe("OpenCodeThreadController pending prompts", () => {
	it("reads the pending permissions a thread was already waiting on when it attaches", async () => {
		const { controller, permissions } = setup();
		permissions.mockResolvedValue({ data: [permission("ses_1")] });

		controller.subscribe(() => undefined);
		await vi.waitFor(() => {
			expect(controller.getState().interactions.permissions.pending["per_1"]).toBeDefined();
		});

		expect(permissions).toHaveBeenCalled();
	});

	it("reads the pending questions a thread was already waiting on when it attaches", async () => {
		const { controller, questions } = setup();
		questions.mockResolvedValue({ data: [question("ses_1")] });

		controller.subscribe(() => undefined);
		await vi.waitFor(() => {
			expect(controller.getState().interactions.questions.pending["que_1"]).toBeDefined();
		});

		expect(questions).toHaveBeenCalled();
	});

	it("re-lists a child thread's prompts after a stream reconnect", async () => {
		const { controller, permissions, emit } = setup();
		asChild(controller);
		controller.subscribe(() => undefined);
		await vi.waitFor(() => expect(permissions).toHaveBeenCalledTimes(1));
		expect(controller.getState().interactions.permissions.pending["per_1"]).toBeUndefined();

		permissions.mockResolvedValue({ data: [permission("ses_1")] });
		emit({ type: "stream.reconnected" });
		await vi.waitFor(() => {
			expect(controller.getState().interactions.permissions.pending["per_1"]).toBeDefined();
		});
	});

	it("reads the pending lists once per client for threads attached together", async () => {
		const { controllerFor, permissions, questions } = setup();
		const controllers = [controllerFor("ses_1"), controllerFor("ses_2"), controllerFor("ses_3")];

		for (const controller of controllers) controller.subscribe(() => undefined);

		await vi.waitFor(() => expect(permissions).toHaveBeenCalled());
		expect(permissions).toHaveBeenCalledTimes(1);
		expect(questions).toHaveBeenCalledTimes(1);
	});

	it("does not resurrect a permission answered while its read was in flight", async () => {
		const { controller, permissions, questions, emit } = setup();
		const permissionsRead = deferred<{ data: unknown[] }>();
		const questionsRead = deferred<{ data: unknown[] }>();
		permissions.mockReturnValue(permissionsRead.promise);
		questions.mockReturnValue(questionsRead.promise);

		controller.subscribe(() => undefined);
		emit({
			type: "permission.asked",
			sessionId: "ses_1",
			properties: permission("ses_1"),
		});
		await vi.waitFor(() => {
			expect(controller.getState().interactions.permissions.pending["per_1"]).toBeDefined();
		});

		await controller.replyToPermission("per_1", "once");
		expect(controller.getState().interactions.permissions.resolved["per_1"]).toBeDefined();

		// The read resolves after the answer with the prompt it had already seen;
		// the queued question proves both reads were applied.
		permissionsRead.resolve({ data: [permission("ses_1")] });
		questionsRead.resolve({ data: [question("ses_1", "que_after")] });
		await vi.waitFor(() => {
			expect(controller.getState().interactions.questions.pending["que_after"]).toBeDefined();
		});

		expect(controller.getState().interactions.permissions.pending["per_1"]).toBeUndefined();
		expect(controller.getState().interactions.permissions.resolved["per_1"]).toBeDefined();
	});

	it("does not resurrect a question rejected while its read was in flight", async () => {
		const { controller, permissions, questions, emit } = setup();
		const permissionsRead = deferred<{ data: unknown[] }>();
		const questionsRead = deferred<{ data: unknown[] }>();
		permissions.mockReturnValue(permissionsRead.promise);
		questions.mockReturnValue(questionsRead.promise);

		controller.subscribe(() => undefined);
		emit({
			type: "question.asked",
			sessionId: "ses_1",
			properties: question("ses_1"),
		});
		await vi.waitFor(() => {
			expect(controller.getState().interactions.questions.pending["que_1"]).toBeDefined();
		});

		await controller.rejectQuestion("que_1");
		expect(controller.getState().interactions.questions.rejected["que_1"]).toBeDefined();

		// Applied in this order, the permission read lands after the stale
		// question read, so its prompt proves the question read was applied.
		questionsRead.resolve({ data: [question("ses_1")] });
		permissionsRead.resolve({ data: [permission("ses_1", "per_after")] });
		await vi.waitFor(() => {
			expect(controller.getState().interactions.permissions.pending["per_after"]).toBeDefined();
		});

		expect(controller.getState().interactions.questions.pending["que_1"]).toBeUndefined();
		expect(controller.getState().interactions.questions.rejected["que_1"]).toBeDefined();
	});
});
