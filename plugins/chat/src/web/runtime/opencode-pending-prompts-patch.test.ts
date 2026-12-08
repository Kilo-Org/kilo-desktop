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
	const client = {
		session: {
			get: vi.fn().mockResolvedValue({ data: { id: sessionId } }),
			messages: vi.fn().mockResolvedValue({ data: [] }),
			status: vi.fn().mockResolvedValue({ data: {} }),
		},
		permission: { list: permissions },
		question: { list: questions },
	} as never as OpencodeClient;
	const controller = new OpenCodeThreadController(
		client,
		() => ({
			subscribe: (listener: Listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		}),
		sessionId,
	);
	const emit = (event: Partial<OpenCodeServerEvent>) => {
		for (const listener of [...listeners]) listener(event as OpenCodeServerEvent);
	};
	return { controller, permissions, questions, emit };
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
});
