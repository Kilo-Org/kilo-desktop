import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { WorkSessionNavigation } from "@kilo-desktop/plugin-work-sessions/contracts";
import { testWebEntry } from "@kilo-desktop/plugin-work-sessions/testing";

import {
	chatPaneObject,
	ComposerBanner,
	Drafts,
	ModelSource,
	TranscriptItem,
} from "../../contracts";
import type { RecordedRequest } from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";

afterEach(() => {
	vi.unstubAllGlobals();
});

const composerInput = () => page.getByTestId("kilo-composer-input");

async function send(text: string) {
	await userEvent.fill(composerInput(), text);
	await page.getByTestId("kilo-composer-send").click();
}

const promptText = (request: RecordedRequest) =>
	(request.body as { parts: { type: string; text?: string }[] }).parts
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("");

describe("the New Session page's composer", () => {
	it("is origin's draft composer, focused, without a strip under it while it has nothing to say", async () => {
		await renderChat({ starter: {} });

		await expect.element(page.getByTestId("kilo-composer-send")).toBeDisabled();
		await expect.element(page.getByTestId("kilo-composer-draft-footer")).not.toBeVisible();
		await vi.waitFor(
			() => expect(document.activeElement?.closest(".aui-composer-root")).not.toBeNull(),
			{ timeout: 5_000 },
		);
	});

	it("takes focus from the button that asked for the page", async () => {
		const host = await renderChat({ starter: {} });
		await expect.element(composerInput()).toBeVisible();
		const newSession = document.createElement("button");
		newSession.textContent = "New session";
		document.body.append(newSession);
		try {
			newSession.focus();

			host.starter.requestFocus();

			await vi.waitFor(
				() => expect(document.activeElement?.closest(".aui-composer-root")).not.toBeNull(),
				{ timeout: 5_000 },
			);
		} finally {
			newSession.remove();
		}
	});

	it("joins a draft-footer warning flush under the composer with copy and a settings action", async () => {
		const host = await renderChat({ starter: {}, unavailableFolderIds: ["f-lib"] });

		const footer = page.getByTestId("kilo-composer-draft-footer");
		const warning = footer.getByTestId("kilo-composer-unavailable-folders");
		await expect.element(warning).toBeVisible();
		await expect.element(warning.getByText("1 workspace folder is unavailable.")).toBeVisible();
		const composer = document.querySelector(".aui-composer-root")!.getBoundingClientRect();
		const footerTop = footer.element().getBoundingClientRect().top;
		// Joined flush beneath the composer without overlapping or leaving a gap.
		expect(footerTop).toBeGreaterThanOrEqual(composer.bottom - 0.5);
		expect(footerTop).toBeLessThanOrEqual(composer.bottom + 0.5);

		await warning.getByRole("button", { name: "Open workspace settings" }).click();
		expect(host.workspaceEdited).toHaveBeenCalledWith({ workspaceId: "w-app" });
	});

	it("pluralizes the draft-footer warning when multiple workspace folders are unavailable", async () => {
		await renderChat({ starter: {}, unavailableFolderIds: ["f-app", "f-lib"] });

		const warning = page
			.getByTestId("kilo-composer-draft-footer")
			.getByTestId("kilo-composer-unavailable-folders");
		await expect.element(warning.getByText("2 workspace folders are unavailable.")).toBeVisible();
	});

	it("starts the work session on the first send, with the chat and an Agent pane for it, then opens it", async () => {
		const host = await renderChat({ starter: {}, instructions: ["Prefer small diffs."] });
		expect(host.workSessions.calls.create).not.toHaveBeenCalled();

		await send("Fix the login form");

		await vi.waitFor(() => expect(host.starter.open).toHaveBeenCalledWith("wses_new_1"));
		expect(host.workSessions.calls.create).toHaveBeenCalledWith({ workspaceId: "w-app" });
		expect(host.workSessions.calls.createChat).toHaveBeenCalledWith(
			expect.objectContaining({ id: "wses_new_1", caller: "kilo.chat" }),
		);
		expect(host.agent.calls.create).toHaveBeenCalledWith(
			expect.objectContaining({
				workSessionId: "wses_new_1",
				directory: "/projects/app",
				workspaceId: "w-app",
			}),
		);
		expect(host.panesOf("wses_new_1")?.panes).toEqual([
			expect.objectContaining({ kind: "kilo.chat/agent", object: chatPaneObject("ses_new_1") }),
		]);
		const [prompt] = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
		expect(promptText(prompt!)).toBe("Fix the login form");
		expect((prompt!.body as { system: string }).system).toContain("Prefer small diffs.");
	});

	it("works in the copy the work session was started in", async () => {
		const host = await renderChat({
			starter: { isolation: { kind: "new-copy", baseBranch: "main" } },
		});

		await send("Hi");

		await vi.waitFor(() => expect(host.starter.open).toHaveBeenCalled());
		expect(host.agent.calls.create).toHaveBeenCalledWith(
			expect.objectContaining({
				directory: "/projects/app/.kilo/worktrees/new",
				worktreeBranch: "kilo/new",
			}),
		);
		const [prompt] = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
		expect(prompt!.directory).toBe("/projects/app/.kilo/worktrees/new");
		expect((prompt!.body as { system: string }).system).toContain(
			JSON.stringify("/projects/app/.kilo/worktrees/new"),
		);
	});

	it("discards the work session when its chat can't start, returning the message", async () => {
		const host = await renderChat({
			starter: {},
			createError: "The Kilo server isn't running.",
		});

		await send("Try this");

		await expect.element(page.getByText("Could not start the chat")).toBeVisible();
		await expect.element(composerInput()).toHaveTextContent("Try this");
		expect(host.workSessions.calls.remove).toHaveBeenCalledWith({
			id: "wses_new_1",
			removeCopy: true,
		});
		expect(host.starter.open).not.toHaveBeenCalled();
	});

	it("opens the work session when its first message fails, where the chat shows why", async () => {
		const host = await renderChat({ starter: {} });
		host.server.failPrompts = true;

		await send("Try this");

		await vi.waitFor(() => expect(host.starter.open).toHaveBeenCalledWith("wses_new_1"));
		expect(host.workSessions.calls.remove).not.toHaveBeenCalled();
	});

	it("starts nothing without Kilo's chats, keeping the message", async () => {
		const host = await renderChat({ starter: {}, withoutAgent: true });

		await send("Hello?");

		await expect.element(page.getByText("Could not start the chat")).toBeVisible();
		await expect.element(composerInput()).toHaveTextContent("Hello?");
		expect(host.workSessions.calls.create).not.toHaveBeenCalled();
	});

	it("still sends the first message when the page goes away while the work session starts", async () => {
		let finishWorktree!: () => void;
		const worktree = new Promise<void>((resolve) => (finishWorktree = resolve));
		const host = await renderChat({
			starter: { isolation: { kind: "new-copy", baseBranch: "main" }, holdStart: worktree },
		});

		await send("Fix the login form");
		await vi.waitFor(() => expect(host.starter.start).toHaveBeenCalled());
		// Another session opened: kilo.work-sessions unmounts the New Session page.
		host.view.unmount();
		finishWorktree();

		await vi.waitFor(
			() =>
				expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(1),
			{ timeout: 5_000 },
		);
		const [prompt] = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
		expect(promptText(prompt!)).toBe("Fix the login form");
		expect(prompt!.directory).toBe("/projects/app/.kilo/worktrees/new");
		expect((prompt!.body as { system: string }).system).toContain(
			JSON.stringify("/projects/app/.kilo/worktrees/new"),
		);
		expect(host.starter.open).not.toHaveBeenCalled();
	});

	it("sends the first message once when the page closes after sending it", async () => {
		const host = await renderChat({ starter: {} });

		await send("Fix the login form");
		await vi.waitFor(() => expect(host.starter.open).toHaveBeenCalledWith("wses_new_1"));
		// Opening the work session closes the New Session page.
		host.view.unmount();
		await vi.waitFor(() =>
			expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(1),
		);

		expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(1);
	});

	it("starts outside a workspace, in the chat's own folder", async () => {
		const host = await renderChat({ starter: {}, workspaceId: null, directory: null });

		await send("Scratch idea");

		await vi.waitFor(() => expect(host.starter.open).toHaveBeenCalledWith("wses_new_1"));
		expect(host.workSessions.calls.create).toHaveBeenCalledWith({ workspaceId: null });
	});

	it("keeps a draft across visiting another session and returning, and clears it once sent", async () => {
		const host = await renderChat({ workSessionsWeb: testWebEntry });
		const window = host.host.renderer.kernelSdk.domainObjects.get(WorkSessionNavigation)!;
		const drafts = host.host.main.kernelSdk.domainObjects.get(Drafts)!;
		const starterInput = () =>
			page.getByTestId("kilo-session-starter").getByTestId("kilo-composer-input");

		await window.methods.closeWorkSession(undefined);
		await expect.element(starterInput()).toBeVisible();
		await userEvent.fill(starterInput(), "Plan the migration");
		await expect.poll(() => drafts.getState().newSession).toBe("Plan the migration");

		// Visit another session (unmounting the New Session page) and write its own draft.
		await window.methods.openWorkSession({ workSessionId: "wses_1" });
		await expect.element(page.getByTestId("kilo-session-starter")).not.toBeInTheDocument();
		await userEvent.fill(page.getByTestId("kilo-composer-input"), "Other session draft");
		await expect
			.poll(() => drafts.getState().drafts.wses_1?.panes?.pane_agent)
			.toBe("Other session draft");

		// Return to the New Session page: the prompt is still there and editable.
		await window.methods.closeWorkSession(undefined);
		await expect.element(starterInput()).toHaveTextContent("Plan the migration");
		await userEvent.click(starterInput());
		await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}Plan the migration step by step");
		await expect.element(starterInput()).toHaveTextContent("Plan the migration step by step");
		await expect.poll(() => drafts.getState().newSession).toBe("Plan the migration step by step");

		// Sending clears the draft so the next visit starts empty.
		await page.getByTestId("kilo-session-starter").getByTestId("kilo-composer-send").click();
		await expect.poll(() => drafts.getState().newSession).toBeUndefined();
		await expect.element(page.getByTestId("kilo-session-starter")).not.toBeInTheDocument();

		await window.methods.closeWorkSession(undefined);
		await expect.element(starterInput()).toHaveTextContent("");
	});

	it("drops the draft when cleared before leaving the New Session page", async () => {
		const host = await renderChat({ workSessionsWeb: testWebEntry });
		const window = host.host.renderer.kernelSdk.domainObjects.get(WorkSessionNavigation)!;
		const starterInput = () =>
			page.getByTestId("kilo-session-starter").getByTestId("kilo-composer-input");

		await window.methods.closeWorkSession(undefined);
		await expect.element(starterInput()).toBeVisible();
		await userEvent.fill(starterInput(), "Never mind");
		await userEvent.click(starterInput());
		await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
		await expect.element(starterInput()).toHaveTextContent("");

		await window.methods.openWorkSession({ workSessionId: "wses_1" });
		await window.methods.closeWorkSession(undefined);
		await expect.element(starterInput()).toHaveTextContent("");
	});

	it("queues the first prompt below the download banner (without 'Considering next steps'), shows transcript status, and sends once ready", async () => {
		let finishDownload!: () => void;
		const downloading = new Promise<{ modelId: string }>((resolve) => {
			finishDownload = () => resolve({ modelId: "qwen-installed" });
		});
		const PENDING_MODEL = "catalog:nvidia:qwen:q4_k_m";
		const localSource = {
			manifest: {
				manifestVersion: 1 as const,
				id: "test.local-source",
				displayName: "Local",
				version: "1.0.0",
				requires: {
					"kilo.chat/model-source": "optional" as const,
					"kilo.chat/composer-banner": "optional" as const,
					"kilo.chat/transcript-item": "optional" as const,
				},
				contributes: {
					extensions: {
						"kilo.chat/model-source": [
							{
								id: "local",
								aiProviderId: "kilo-desktop-model-server",
								title: "Local Model Server",
							},
						],
						"kilo.chat/composer-banner": [{ id: "banner" }],
						"kilo.chat/transcript-item": [{ id: "transcript" }],
					},
				},
			},
			web: {
				register(sdk: PluginSdk) {
					sdk.extensions.implement(ModelSource, "local", {
						State: ({ children }) =>
							children({
								status: { status: "idle" },
								modelIds: [],
								pending: false,
								catalogModels: [
									{
										id: "nvidia:qwen",
										name: "Qwen 3",
										defaultQuantizationId: "q4_k_m",
										quantizations: [
											{
												id: "q4_k_m",
												label: "Q4_K_M",
												sizeBytes: 2_000_000_000,
												recommended: true,
												targetModelId: PENDING_MODEL,
											},
										],
									},
								],
							}),
						selectCatalogQuantization: async () => ({ modelId: PENDING_MODEL }),
						prepare: () => downloading,
					});
					sdk.extensions.implement(ComposerBanner, "banner", {
						Component: ({ chatId }) =>
							chatId ? <div data-qa-id="test-download-banner">Downloading Qwen 3 · 5%</div> : null,
					});
					sdk.extensions.implement(TranscriptItem, "transcript", {
						State: ({ context, children }) =>
							children(
								context.chatId
									? [
											{
												id: "dl-1",
												createdAt: 1,
												node: (
													<div data-qa-id="test-transcript-download">
														Downloading Qwen 3 in chat
													</div>
												),
											},
										]
									: [],
							),
					});
				},
			},
		};
		const host = await renderChat({ workSessionsWeb: testWebEntry, plugins: [localSource] });
		const window = host.host.renderer.kernelSdk.domainObjects.get(WorkSessionNavigation)!;
		await window.methods.closeWorkSession(undefined);

		const starter = page.getByTestId("kilo-session-starter");
		await starter.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId("kilo-model-selector-rail-kilo-desktop-model-server").click();
		await page.getByTestId("kilo-model-catalog-option-nvidia:qwen").click();
		await userEvent.fill(starter.getByTestId("kilo-composer-input"), "Hello downloading model");
		await starter.getByTestId("kilo-composer-send").click();

		await vi.waitFor(() => expect(window.getState().activeWorkSessionId).toBe("wses_new_1"));
		await expect.element(page.getByTestId("kilo-chat-thread")).toBeVisible();
		await expect.element(page.getByTestId("test-transcript-download")).toBeVisible();

		// Prompt is queued below the download banner, with NO "Considering next steps" or Stop button!
		const bannerEl = page.getByTestId("test-download-banner");
		const queueEl = page.getByTestId("kilo-composer-queue");
		await expect.element(bannerEl).toBeVisible();
		await expect.element(queueEl).toBeVisible();
		await expect
			.element(page.getByTestId("kilo-composer-queue-toggle"))
			.toHaveTextContent("1 queued · Waiting for model");
		await expect
			.element(page.getByTestId("kilo-composer-queue-text"))
			.toHaveTextContent("Hello downloading model");
		expect(bannerEl.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
			queueEl.element().getBoundingClientRect().top + 1,
		);
		await expect.element(page.getByTestId("kilo-composer-stop")).not.toBeInTheDocument();
		await expect.element(page.getByText("Considering next steps")).not.toBeInTheDocument();
		expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(0);

		finishDownload();

		await vi.waitFor(() =>
			expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(1),
		);
		const [prompt] = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
		expect(promptText(prompt!)).toBe("Hello downloading model");
		expect(prompt?.body).toMatchObject({
			model: { providerID: "kilo-desktop-model-server", modelID: "qwen-installed" },
		});
	});

	it("immediately sends a queued download-held prompt on a ready model when the user switches models", async () => {
		await page.viewport(1200, 800);
		const neverFinishes = new Promise<void>(() => {});
		const PENDING_MODEL = "catalog:nvidia:qwen:q4_k_m";
		const localSource = {
			manifest: {
				manifestVersion: 1 as const,
				id: "test.local-source",
				displayName: "Local",
				version: "1.0.0",
				requires: { "kilo.chat/model-source": "optional" as const },
				contributes: {
					extensions: {
						"kilo.chat/model-source": [
							{
								id: "local",
								aiProviderId: "kilo-desktop-model-server",
								title: "Local Model Server",
							},
						],
					},
				},
			},
			web: {
				register(sdk: PluginSdk) {
					sdk.extensions.implement(ModelSource, "local", {
						State: ({ children }) =>
							children({
								status: { status: "idle" },
								modelIds: [],
								pending: false,
								catalogModels: [
									{
										id: "nvidia:qwen",
										name: "Qwen 3",
										defaultQuantizationId: "q4_k_m",
										quantizations: [
											{
												id: "q4_k_m",
												label: "Q4_K_M",
												sizeBytes: 2_000_000_000,
												recommended: true,
												targetModelId: PENDING_MODEL,
											},
										],
									},
								],
							}),
						selectCatalogQuantization: async () => ({ modelId: PENDING_MODEL }),
						prepare: () => neverFinishes,
					});
				},
			},
		};
		const host = await renderChat({ workSessionsWeb: testWebEntry, plugins: [localSource] });
		const window = host.host.renderer.kernelSdk.domainObjects.get(WorkSessionNavigation)!;
		await window.methods.closeWorkSession(undefined);

		const starter = page.getByTestId("kilo-session-starter");
		await starter.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId("kilo-model-selector-rail-kilo-desktop-model-server").click();
		await page.getByTestId("kilo-model-catalog-option-nvidia:qwen").click();
		await userEvent.fill(starter.getByTestId("kilo-composer-input"), "Answer on ready model");
		await starter.getByTestId("kilo-composer-send").click();

		await vi.waitFor(() => expect(window.getState().activeWorkSessionId).toBe("wses_new_1"));
		await expect.element(page.getByTestId("kilo-composer-queue")).toBeVisible();
		expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(0);

		// Switch to ready model Deep Two -> queued prompt dispatches immediately on acme/deep-2!
		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId("kilo-model-selector-rail-acme").click();
		await page.getByRole("option", { name: /Deep Two/ }).click();

		await vi.waitFor(() =>
			expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(1),
		);
		const [prompt] = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
		expect(promptText(prompt!)).toBe("Answer on ready model");
		expect(prompt?.body).toMatchObject({
			model: { providerID: "acme", modelID: "deep-2" },
		});
	});
});
