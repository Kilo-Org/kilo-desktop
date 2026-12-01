import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { PluginEntry } from "@kilo-desktop/kernel";
import type { ModelsState } from "@kilo-desktop/plugin-core/contracts";

import {
	chatPaneObject,
	MarkdownExtension,
	type MarkdownExtensionImplementation,
} from "../contracts";
import { agentPane, chatSummary } from "../test/chat-host";
import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type FakeMessage,
} from "../test/fake-kilo-server";
import { SIGNED_IN, SIGNED_OUT } from "../test/kernel-harness";
import { renderChat } from "../test/render-chat";
import { expectPresent } from "../test/transcript";

afterEach(() => {
	vi.unstubAllGlobals();
});

const QUESTION = "What does login do?";

function chatWith(parts: Record<string, unknown>[], userPatch: Partial<FakeMessage["info"]> = {}) {
	const user = userMessage("ses_a", "msg_1", QUESTION);
	return [
		{ ...user, info: { ...user.info, ...userPatch } },
		assistantMessage("ses_a", "msg_2", "msg_1", parts),
	];
}

async function showChat(
	messages: FakeMessage[],
	options: Omit<Parameters<typeof renderChat>[0] & object, "server"> = {},
) {
	const server = new FakeKiloServer();
	server.addChat({ id: "ses_a", directory: "/projects/app", title: "Chat", messages });
	const host = await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		...options,
	});
	await expect.element(page.getByText(QUESTION).first()).toBeInTheDocument();
	return host;
}

/** A plugin contributing `extensions`, with renderer and main entries. */
function contributor(
	extensions: Record<string, unknown[]>,
	entries: { web?: PluginEntry; main?: PluginEntry },
) {
	return {
		manifest: {
			manifestVersion: 1,
			id: "acme.tools",
			displayName: "Acme tools",
			version: "1.0.0",
			requires: { "kilo.chat/markdown-extension": "optional" },
			contributes: { extensions },
		},
		...entries,
	};
}

const reply = (text: string) => ({ type: "text", text, time: { start: 3, end: 4 } });

const promptsTo = (server: FakeKiloServer) =>
	server.requestsTo("POST", "/session/ses_a/prompt_async");

describe("the markdown-extension point", () => {
	it("decorates the transcript's markdown, knowing where it is", async () => {
		const shout: MarkdownExtensionImplementation = (context) => ({
			decorateComponents: (next) => ({
				...next,
				strong: ({ children }) => (
					<strong data-qa-id="acme-shout" data-session={context.workSessionId}>
						{children}!
					</strong>
				),
			}),
		});
		await showChat(chatWith([reply("It posts **credentials**.")]), {
			plugins: [
				contributor(
					{ "kilo.chat/markdown-extension": [{ id: "shout" }] },
					{
						web: {
							activate(sdk) {
								sdk.extensions.implement(MarkdownExtension, "shout", shout);
							},
						},
					},
				),
			],
		});

		await expect.element(page.getByTestId("acme-shout")).toHaveTextContent("credentials!");
		expect(expectPresent('[data-qa-id="acme-shout"]').dataset.session).toBe("wses_1");
	});
});

describe("reverting and retrying", () => {
	const CHANGES = { summary: { diffs: [{ file: "login.ts", additions: 3, deletions: 1 }] } };

	it("reverts to a prompt that changed files and puts it back in the composer", async () => {
		const host = await showChat(chatWith([reply("Changed login.")], CHANGES));

		const revert = page.getByTestId("kilo-revert-to-here-button");
		await expect.element(revert).toBeInTheDocument();
		(revert.element() as HTMLElement).click();

		await expect
			.poll(() => host.server.requestsTo("POST", "/session/ses_a/revert")[0]?.body)
			.toMatchObject({ messageID: "msg_1" });
		await expect.element(page.getByTestId("kilo-composer-header")).toBeVisible();
		await expect.element(page.getByTestId("kilo-composer-input")).toHaveTextContent(QUESTION);

		await page.getByTestId("kilo-revert-undo-button").click();
		await expect
			.poll(() => host.server.requestsTo("POST", "/session/ses_a/unrevert").length)
			.toBe(1);
	});

	it("lists the reverted prompts and restores them one at a time", async () => {
		const first = userMessage("ses_a", "msg_1", QUESTION);
		const firstReply = assistantMessage("ses_a", "msg_2", "msg_1", [reply("Changed login.")]);
		const second = userMessage("ses_a", "msg_3", "Now fix signup");
		const secondReply = assistantMessage("ses_a", "msg_4", "msg_3", [reply("Changed signup.")]);
		const withImage = {
			...second,
			info: { ...second.info, ...CHANGES },
			parts: [
				...second.parts,
				{
					id: "msg_3_f",
					sessionID: "ses_a",
					messageID: "msg_3",
					type: "file",
					mime: "image/png",
					filename: "shot.png",
					url: "data:image/png;base64,iVBORw0KGgo=",
				},
				{
					id: "msg_3_d",
					sessionID: "ses_a",
					messageID: "msg_3",
					type: "file",
					mime: "text/csv",
					filename: "data.csv",
					url: "data:text/csv;base64,YSxi",
				},
			],
		};
		const host = await showChat([
			{ ...first, info: { ...first.info, ...CHANGES } },
			firstReply,
			withImage,
			secondReply,
		]);

		const reverts = page.getByTestId("kilo-revert-to-here-button");
		await expect.element(reverts.nth(1)).toBeInTheDocument();
		(reverts.first().element() as HTMLElement).click();
		await expect.element(page.getByTestId("kilo-composer-header")).toBeVisible();
		await page.getByTestId("kilo-revert-messages-toggle").click();
		await expect.element(page.getByTestId("kilo-revert-message-row").nth(1)).toBeVisible();

		await page.getByTestId("kilo-revert-row-restore-button").first().click();

		await expect
			.poll(() => host.server.requestsTo("POST", "/session/ses_a/revert").at(-1)?.body)
			.toMatchObject({ messageID: "msg_3" });
		await expect
			.element(page.getByTestId("kilo-composer-input"))
			.toHaveTextContent("Now fix signup");
	});

	it("offers no revert for a prompt that changed nothing", async () => {
		await showChat(chatWith([reply("Nothing to change.")]));

		await expect.element(page.getByText("Nothing to change.")).toBeVisible();
		expect(document.querySelector('[data-qa-id="kilo-revert-to-here-button"]')).toBeNull();
	});

	it("retries a prompt the Gateway refused once the person has signed in", async () => {
		const prompt = userMessage("ses_a", "msg_1", QUESTION);
		const failed = assistantMessage("ses_a", "msg_2", "msg_1", []);
		const host = await showChat(
			[
				prompt,
				{
					...failed,
					info: {
						...failed.info,
						error: {
							name: "APIError",
							data: { message: '{"error":{"code":"PAID_MODEL_AUTH_REQUIRED"}}' },
						},
					},
				},
			],
			{ identity: SIGNED_IN },
		);

		await expect.element(page.getByTestId("kilo-message-error-signed-in")).toBeVisible();
		await page.getByTestId("kilo-message-error-retry").click();

		await expect
			.poll(() => promptsTo(host.server)[0]?.body)
			.toMatchObject({ messageID: "msg_1", parts: [] });
	});
});

/** kilo.core's models with only Kilo's gateway and its Auto model, configured as the default. */
const KILO_AUTO_ONLY: Partial<ModelsState> = {
	aiProviders: {
		kilo: { id: "kilo", name: "Kilo", connected: true, env: [], canDisconnect: false },
	},
	models: {
		"kilo/auto": {
			aiProviderId: "kilo",
			modelId: "auto",
			name: "Auto",
			variants: [],
			attachments: true,
			reasoning: false,
			free: false,
			byok: false,
		},
	},
	defaults: { kilo: "auto" },
	configuredModel: { aiProviderId: "kilo", modelId: "auto" },
};

describe("a Kilo Gateway model refused while signed out", () => {
	it("offers to connect", async () => {
		const server = new FakeKiloServer();
		const prompt = userMessage("ses_a", "msg_1", QUESTION);
		const failed = assistantMessage("ses_a", "msg_2", "msg_1", []);
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Chat",
			messages: [
				prompt,
				{
					...failed,
					info: {
						...failed.info,
						error: {
							name: "APIError",
							data: { message: '{"error":{"code":"PAID_MODEL_AUTH_REQUIRED"}}' },
						},
					},
				},
			],
		});
		const host = await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
			identity: SIGNED_OUT,
			models: KILO_AUTO_ONLY,
		});

		await page.getByTestId("kilo-message-error-signin").click();

		await vi.waitFor(() => expect(host.signIn).toHaveBeenCalled());
	});

	it("says so, and offers to connect, when the turn failed before any reply", async () => {
		// Started with a refused sign-in, Kilo can't list its models, so it refuses the turn
		// before replying: the chat's error is all there is.
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Chat",
			messages: [userMessage("ses_a", "msg_1", QUESTION)],
		});
		const lastError = {
			name: "ProviderModelNotFoundError",
			message:
				"Model not found: kilo/auto. Failed to load the Kilo model catalog (HTTP 401). Check your connection and credentials.",
		};
		const host = await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [
				chatSummary("ses_a", {
					activity: { status: "idle", lastError, pendingPermissionIds: [], pendingQuestionIds: [] },
				}),
			],
			identity: SIGNED_OUT,
			models: KILO_AUTO_ONLY,
		});

		const card = page.getByTestId("chat-message-error");
		await expect.element(card.getByText("You've been signed out of Kilo")).toBeVisible();
		await card.getByTestId("kilo-message-error-signin").click();

		await vi.waitFor(() => expect(host.signIn).toHaveBeenCalled());
	});
});
