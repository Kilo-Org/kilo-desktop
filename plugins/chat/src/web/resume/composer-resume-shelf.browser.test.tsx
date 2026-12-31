import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { PluginEntry } from "@kilo-desktop/kernel";

import { chatPaneObject, ModelSource } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { renderChat } from "../../test/render-chat";
import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type FakeMessage,
} from "../../test/fake-kilo-server";
import { resetDismissedResumeTargets } from "./ComposerResumeShelf";

afterEach(() => {
	vi.unstubAllGlobals();
	resetDismissedResumeTargets();
});

const shelf = () => page.getByTestId("kilo-resume-shelf");
const shelfLabel = () => page.getByTestId("kilo-resume-label");
const resumeButton = () => page.getByTestId("kilo-resume-button");
const dismissButton = () => page.getByTestId("kilo-resume-dismiss");
const shelfStatus = () => page.getByTestId("kilo-resume-status");

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

/** Events emitted before the window subscribes to `/global/event` are lost. */
async function eventStreamOpen(server: FakeKiloServer): Promise<void> {
	await vi.waitFor(() => expect(server.openStreams).toBeGreaterThan(0));
}

function interruptedAssistant(
	chatId: string,
	id: string,
	parentID: string,
	text: string,
	overrides: Record<string, unknown> = {},
): FakeMessage {
	const base = assistantMessage(chatId, id, parentID, [
		{ type: "text", text, time: { start: 1, end: 2 } },
	]);
	const { finish: _finish, ...restInfo } = base.info;
	return {
		...base,
		info: { ...restInfo, ...overrides },
	};
}

describe("ComposerResumeShelf", () => {
	it("resumes an interrupted assistant turn in place without adding a user message", async () => {
		const server = new FakeKiloServer();
		const gate = deferred();
		server.resumeGate = gate.promise;
		server.addChat({
			id: "ses_int",
			directory: "/projects/app",
			title: "Interrupted",
			messages: [
				userMessage("ses_int", "msg_u1", "Build the feature"),
				interruptedAssistant("ses_int", "msg_a1", "msg_u1", "Started implementing..."),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_int") }),
			chats: [chatSummary("ses_int")],
		});

		await expect.element(shelf()).toBeVisible();
		await expect.element(shelfLabel()).toHaveTextContent("Response interrupted");
		await eventStreamOpen(server);

		await resumeButton().click();
		await expect.element(resumeButton()).toBeDisabled();
		await expect.element(resumeButton()).toHaveTextContent("Resuming…");
		await expect.element(shelfStatus()).toHaveTextContent("Resuming…");

		await vi.waitFor(() => {
			expect(server.requestsTo("POST", "/kilocode/session/ses_int/resume")).toHaveLength(1);
		});
		expect(server.requestsTo("POST", "/kilocode/session/ses_int/resume")[0]?.body).toEqual({
			messageID: "msg_a1",
			snapshotInitialization: "wait",
		});

		gate.resolve();
		server.emit("session.status", { sessionID: "ses_int", status: { type: "busy" } });
		await expect.element(shelf()).not.toBeInTheDocument();

		const continued = assistantMessage("ses_int", "msg_a2", "msg_u1", [
			{ type: "text", text: "Finished implementing.", time: { start: 3, end: 4 } },
		]);
		server.emit("message.updated", { info: continued.info }, "/projects/app");
		for (const part of continued.parts) {
			server.emit("message.part.updated", { part }, "/projects/app");
		}
		server.emit("session.idle", { sessionID: "ses_int" });

		await expect.element(page.getByText("Finished implementing.")).toBeVisible();
		await expect.element(shelf()).not.toBeInTheDocument();
		expect(server.requestsTo("POST", "/session/ses_int/prompt_async")).toHaveLength(0);
	});

	it("shows 'Response stopped' for an aborted turn and resumes via kilocode.resumeSession", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_stop",
			directory: "/projects/app",
			title: "Stopped",
			messages: [
				userMessage("ses_stop", "msg_u1", "Analyze the logs"),
				interruptedAssistant("ses_stop", "msg_a1", "msg_u1", "Reading...", {
					finish: "stop",
					error: { name: "MessageAbortedError", data: { message: "Aborted" } },
				}),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_stop") }),
			chats: [chatSummary("ses_stop")],
		});

		await expect.element(shelfLabel()).toHaveTextContent("Response stopped");
		await resumeButton().click();

		await vi.waitFor(() => {
			expect(server.requestsTo("POST", "/kilocode/session/ses_stop/resume")).toHaveLength(1);
		});
	});

	it("resumes a trailing unanswered user turn in place via prompt_async", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_user",
			directory: "/projects/app",
			title: "Unanswered user",
			messages: [userMessage("ses_user", "msg_u1", "Run the migration")],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_user") }),
			chats: [chatSummary("ses_user")],
		});

		await expect.element(shelfLabel()).toHaveTextContent("Response interrupted");
		await eventStreamOpen(server);
		await resumeButton().click();

		await vi.waitFor(() => {
			expect(server.requestsTo("POST", "/session/ses_user/prompt_async")).toHaveLength(1);
		});
		expect(server.requestsTo("POST", "/session/ses_user/prompt_async")[0]?.body).toMatchObject({
			messageID: "msg_u1",
			parts: [],
			snapshotInitialization: "wait",
		});
		expect(server.chats.get("ses_user")?.messages).toHaveLength(1);
		// Kilo republishes only the message's info, so the prompt keeps its text.
		await expect.element(page.getByText("Run the migration")).toBeVisible();
	});

	it("can still be dismissed when Kilo accepts the resume but starts no turn", async () => {
		// A Stop pauses the session and an in-place re-prompt (empty parts) does not
		// lift it, so Kilo stores the prompt without running it; the fake starts nothing too.
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_paused",
			directory: "/projects/app",
			title: "Paused",
			messages: [userMessage("ses_paused", "msg_u1", "Run the migration")],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_paused") }),
			chats: [chatSummary("ses_paused")],
		});

		await eventStreamOpen(server);
		await resumeButton().click();
		await vi.waitFor(() => {
			expect(server.requestsTo("POST", "/session/ses_paused/prompt_async")).toHaveLength(1);
		});
		// Settled with no run: the button stops claiming progress but stays latched,
		// so a second click cannot queue another re-prompt, and Dismiss is the way out.
		await expect.element(page.getByText("Run the migration")).toBeVisible();
		await expect.element(resumeButton()).toBeDisabled();
		await expect.element(resumeButton()).toHaveTextContent("Resume sent");
		await expect.element(shelfStatus()).toHaveTextContent("Resume sent");
		expect(server.requestsTo("POST", "/session/ses_paused/prompt_async")).toHaveLength(1);

		await dismissButton().click();
		await expect.element(shelf()).not.toBeInTheDocument();
	});

	it("dismisses the shelf for that interrupted message", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_dismiss",
			directory: "/projects/app",
			title: "Dismissible",
			messages: [
				userMessage("ses_dismiss", "msg_u1", "Refactor"),
				interruptedAssistant("ses_dismiss", "msg_a1", "msg_u1", "Partial..."),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_dismiss") }),
			chats: [chatSummary("ses_dismiss")],
		});

		await expect.element(shelf()).toBeVisible();
		await dismissButton().click();
		await expect.element(shelf()).not.toBeInTheDocument();
	});

	it("shows an error toast and re-enables Resume when the server rejects resume", async () => {
		const server = new FakeKiloServer();
		server.resumeError = {
			status: 400,
			message: "This session cannot be resumed in its current state.",
		};
		server.addChat({
			id: "ses_err",
			directory: "/projects/app",
			title: "Error",
			messages: [
				userMessage("ses_err", "msg_u1", "Do work"),
				interruptedAssistant("ses_err", "msg_a1", "msg_u1", "Partial..."),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_err") }),
			chats: [chatSummary("ses_err")],
		});

		await resumeButton().click();

		await expect.element(page.getByText("Could not resume the session")).toBeVisible();
		await expect.element(resumeButton()).toBeEnabled();
		await expect.element(resumeButton()).toHaveTextContent("Resume");

		// The failure left the turn resumable: a second try reaches the server again.
		server.resumeError = undefined;
		await resumeButton().click();
		await expect.element(resumeButton()).toBeDisabled();
		await vi.waitFor(() => {
			expect(server.requestsTo("POST", "/kilocode/session/ses_err/resume")).toHaveLength(2);
		});
	});

	it("prepares a local model source before calling resumeSession", async () => {
		const prepareGate = deferred();
		const prepare = vi.fn(async (_modelId: string) => {
			await prepareGate.promise;
		});
		const localSourcePlugin = {
			manifest: {
				manifestVersion: 1,
				id: "acme.local-models",
				displayName: "Local models",
				version: "1.0.0",
				requires: { "kilo.chat/model-source": "optional" },
				contributes: {
					extensions: {
						"kilo.chat/model-source": [
							{
								id: "local",
								aiProviderId: "local-gguf",
								title: "Local",
								settingsSection: "local-models",
							},
						],
					},
				},
			},
			web: {
				register(sdk) {
					sdk.extensions.implement(ModelSource, "local", {
						State: ({ children }) =>
							children({
								status: { status: "ready" },
								modelIds: ["qwen-7b"],
								pending: false,
							}),
						start: async () => undefined,
						prepare,
					});
				},
			} satisfies PluginEntry,
		};

		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_local",
			directory: "/projects/app",
			title: "Local model",
			messages: [
				userMessage("ses_local", "msg_u1", "Summarize"),
				interruptedAssistant("ses_local", "msg_a1", "msg_u1", "Halfway...", {
					providerID: "local-gguf",
					modelID: "qwen-7b",
				}),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_local") }),
			chats: [chatSummary("ses_local")],
			plugins: [localSourcePlugin],
		});

		await expect.element(shelf()).toBeVisible();
		await resumeButton().click();

		await vi.waitFor(() => {
			expect(prepare).toHaveBeenCalledWith("qwen-7b");
		});
		// Resume request waits until local model preparation completes.
		expect(server.requestsTo("POST", "/kilocode/session/ses_local/resume")).toHaveLength(0);

		prepareGate.resolve();
		await vi.waitFor(() => {
			expect(server.requestsTo("POST", "/kilocode/session/ses_local/resume")).toHaveLength(1);
		});
	});

	it("stays hidden for completed turns", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_done",
			directory: "/projects/app",
			title: "Done",
			messages: [
				userMessage("ses_done", "msg_u1", "Hi"),
				assistantMessage("ses_done", "msg_a1", "msg_u1", [
					{ type: "text", text: "All done.", time: { start: 1, end: 2 } },
				]),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_done") }),
			chats: [chatSummary("ses_done")],
		});

		await expect.element(page.getByText("All done.")).toBeVisible();
		await expect.element(shelf()).not.toBeInTheDocument();
	});

	it("stays hidden for non-abort API errors", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_api_err",
			directory: "/projects/app",
			title: "API Error",
			messages: [
				userMessage("ses_api_err", "msg_u1", "Hi"),
				interruptedAssistant("ses_api_err", "msg_a1", "msg_u1", "", {
					error: { name: "APIError", data: { message: "Provider unavailable" } },
				}),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_api_err") }),
			chats: [chatSummary("ses_api_err")],
		});

		await expect.element(page.getByText("Provider unavailable")).toBeVisible();
		await expect.element(shelf()).not.toBeInTheDocument();
	});

	it("gives way to the error when Kilo reports the unanswered prompt as failed", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_failed",
			directory: "/projects/app",
			title: "Failed prompt",
			messages: [userMessage("ses_failed", "msg_u1", "Run the migration")],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_failed") }),
			chats: [chatSummary("ses_failed")],
		});
		await expect.element(shelf()).toBeVisible();
		await eventStreamOpen(server);

		server.emit(
			"session.error",
			{
				sessionID: "ses_failed",
				error: { name: "UnknownError", data: { message: "Model not found: acme/gone." } },
			},
			"/projects/app",
		);

		await expect
			.element(page.getByTestId("chat-message-error"))
			.toHaveTextContent("Model not found: acme/gone.");
		await expect.element(shelf()).not.toBeInTheDocument();
	});

	it("stays hidden while a permission is pending, then offers Resume once it is answered", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_perm",
			directory: "/projects/app",
			title: "Permission",
			messages: [
				userMessage("ses_perm", "msg_u1", "Clean the build"),
				interruptedAssistant("ses_perm", "msg_a1", "msg_u1", "Partial..."),
			],
		});
		server.askPermission("ses_perm", {
			id: "per_1",
			permission: "bash",
			patterns: ["rm -rf build"],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_perm") }),
			chats: [chatSummary("ses_perm")],
		});

		await expect.element(page.getByTestId("kilo-permission-card")).toBeVisible();
		await expect.element(shelf()).not.toBeInTheDocument();

		await eventStreamOpen(server);
		await page.getByTestId("kilo-permission-once").click();
		server.emit("permission.replied", {
			sessionID: "ses_perm",
			requestID: "per_1",
			reply: "once",
		});

		await expect.element(page.getByTestId("kilo-composer-input")).toBeInTheDocument();
		await expect.element(shelf()).toBeVisible();
	});

	it("stays hidden while the session is busy, and appears once it is idle", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_busy",
			directory: "/projects/app",
			title: "Busy",
			messages: [
				userMessage("ses_busy", "msg_u1", "Keep going"),
				interruptedAssistant("ses_busy", "msg_a1", "msg_u1", "Partial..."),
			],
		});
		server.emit("session.status", { sessionID: "ses_busy", status: { type: "busy" } });

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_busy") }),
			chats: [chatSummary("ses_busy")],
		});

		await expect.element(page.getByText("Partial...")).toBeVisible();
		await expect.element(shelf()).not.toBeInTheDocument();

		await eventStreamOpen(server);
		server.emit("session.idle", { sessionID: "ses_busy" });
		await expect.element(shelf()).toBeVisible();
	});

	it("stays hidden when a revert is pending", async () => {
		const server = new FakeKiloServer();
		server.revertedTo.set("ses_rev", "msg_u1");
		server.addChat({
			id: "ses_rev",
			directory: "/projects/app",
			title: "Reverted",
			messages: [
				userMessage("ses_rev", "msg_u1", "Hi"),
				interruptedAssistant("ses_rev", "msg_a1", "msg_u1", "Partial..."),
			],
		});

		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_rev") }),
			chats: [chatSummary("ses_rev")],
		});

		await expect.element(page.getByTestId("kilo-revert-undo-button")).toBeVisible();
		await expect.element(shelf()).not.toBeInTheDocument();
	});

	it("stays hidden on the draft session starter", async () => {
		const server = new FakeKiloServer();
		await renderChat({ server, starter: {} });

		await expect.element(page.getByTestId("kilo-composer-input")).toBeVisible();
		await expect.element(shelf()).not.toBeInTheDocument();
	});
});
