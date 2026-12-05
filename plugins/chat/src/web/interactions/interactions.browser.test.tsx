import type { FormInfo, PermissionRequest, SessionMessageInfo } from "@kilocode/client";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { definePlugin, type PluginEntry } from "@kilo-desktop/kernel";
import { defineTool, Tool, toolWireName } from "@kilo-desktop/plugin-core/contracts";
import { PermissionAutoAnswer } from "@kilo-desktop/plugin-work-sessions/contracts";

import { AutoApprove, PermissionRenderer, type PermissionDetailProps } from "../../contracts";
import { activateAutoApprove } from "../../main/auto-approve";
import { renderInKernel } from "../../test/kernel-harness";
import { assistantMessage, questionForm, text, userMessage } from "../../test/kilo2/fixtures";
import { ChatStore } from "../runtime/store/chat-store";
import { ChatSessionProvider } from "../runtime/store/chat-session";
import { ChatStoreProvider } from "../runtime/store/hooks";
import {
	createFakeClient,
	runningTool,
	serverEvent,
	type FakeClient,
} from "../runtime/store/test-fixtures";
import { KiloComposerInteraction, PendingInteractionPrompt } from "./kilo-composer-interaction";
import {
	PendingInteractionsProvider,
	PendingInteractionsScope,
} from "./PendingInteractionsContext";
import { implementPermissionAutoAnswer } from "./visible-permissions";

const CHAT = "ses_a";
const CHILD = "ses_child";
const INSTALL_TOOL = "acme.tools/install";
const INSTALL_WIRE_NAME = toolWireName(INSTALL_TOOL);

const COMPOSER = <p data-qa-id="kilo-composer-input">Composer</p>;

/** A subagent call running `CHILD`, described as `description`. */
const subagentCall = (description: string) =>
	runningTool(
		"call_sub",
		"subagent",
		{ agent: "explore", description, prompt: "Go" },
		{ sessionID: CHILD },
	);

const permission = (id: string, patch: Partial<PermissionRequest> = {}): PermissionRequest => ({
	id,
	sessionID: CHAT,
	action: "shell",
	resources: ["ls"],
	metadata: {},
	...patch,
});

/** `PermissionRequest` as the v2 stream announces it. */
const asked = (request: PermissionRequest) =>
	serverEvent("permission.asked", { ...request } as Record<string, unknown>);

const formCreated = (form: FormInfo) =>
	serverEvent("form.created", { sessionID: form.sessionID, form });

/** A form whose questions take only the offered answers. */
const withoutCustomAnswers = (form: FormInfo): FormInfo => ({
	...form,
	fields: form.fields.map((field) => ({ ...field, custom: false })) as FormInfo["fields"],
});

/** A plugin contributing `extensions`, with window and main entries. */
function contributor(
	extensions: Record<string, unknown[]>,
	entries: { web?: PluginEntry; main?: PluginEntry },
) {
	const manifest = {
		manifestVersion: 1,
		id: "acme.tools",
		displayName: "Acme tools",
		version: "1.0.0",
		requires: {
			"kilo.chat/permission-renderer": "optional",
			"kilo.core/tool": "optional",
		},
		contributes: { extensions },
	};
	return {
		main: { manifest, ...(entries.main ? { entry: entries.main } : {}) },
		renderer: { manifest, ...(entries.web ? { entry: entries.web } : {}) },
	};
}

interface ShowOptions {
	readonly messages?: SessionMessageInfo[];
	readonly childMessages?: SessionMessageInfo[];
	readonly permissions?: Record<string, PermissionRequest[]>;
	readonly forms?: Record<string, FormInfo[]>;
	readonly plugin?: ReturnType<typeof contributor>;
	readonly autoApprove?: boolean;
	/** Show only `CHILD`'s prompts, as the subagent pane does. */
	readonly scope?: string;
}

/**
 * The dock's prompt over a real `ChatStore` holding `CHAT` (and `CHILD`
 * when a subagent call runs it), its prompts read from the fake client
 * when the chat loads and announced on the store afterwards.
 */
async function showPrompt(options: ShowOptions = {}) {
	const fake: FakeClient = createFakeClient();
	fake.transcripts.set(
		CHAT,
		options.messages ?? [userMessage("Go", { id: "msg_1" }), assistantMessage([text("Ready.")])],
	);
	if (options.childMessages) fake.transcripts.set(CHILD, options.childMessages);
	for (const [sessionId, requests] of Object.entries(options.permissions ?? {})) {
		fake.permissions.set(sessionId, requests);
	}
	for (const [sessionId, forms] of Object.entries(options.forms ?? {})) {
		fake.forms.set(sessionId, forms);
	}
	const store = new ChatStore({
		client: fake.client,
		onError: () => undefined,
		backgroundReads: false,
	});
	store.retain(CHAT);
	await vi.waitFor(() => expect(store.getSession(CHAT)?.status.loadState.type).toBe("ready"));
	if (options.childMessages) {
		await vi.waitFor(() => expect(store.getSession(CHILD)?.status.loadState.type).toBe("ready"));
	}

	const prompt = options.scope ? (
		<PendingInteractionsScope sessionId={options.scope}>
			<PendingInteractionPrompt fallback={COMPOSER} acceptOnEnter={false} />
		</PendingInteractionsScope>
	) : (
		<PendingInteractionsProvider>
			<KiloComposerInteraction fallback={COMPOSER} />
		</PendingInteractionsProvider>
	);
	const host = await renderInKernel(
		<ChatStoreProvider store={store}>
			<ChatSessionProvider sessionId={CHAT}>{prompt}</ChatSessionProvider>
		</ChatStoreProvider>,
		{
			...(options.autoApprove
				? { chatMain: definePlugin({ activate: (sdk) => activateAutoApprove(sdk) }) }
				: {}),
			chatWeb: definePlugin({ activate: (sdk) => implementPermissionAutoAnswer(sdk) }),
			...(options.plugin
				? { plugins: [options.plugin.main], rendererPlugins: [options.plugin.renderer] }
				: {}),
		},
	);
	return { ...host, fake, store };
}

describe("permission requests", () => {
	it("replace the composer with a permission card until the person answers", async () => {
		const { screen, store, fake } = await showPrompt();
		await expect.element(screen.getByTestId("kilo-composer-input")).toBeVisible();

		store.applyBatch([
			asked(
				permission("per_1", {
					resources: ["rm -rf build", "*"],
					save: ["rm *"],
					metadata: { description: "Clean the build" },
				}),
			),
		]);

		const card = screen.getByTestId("kilo-permission-card");
		await expect.element(card).toBeVisible();
		await expect.element(card.getByText("rm -rf build")).toBeVisible();
		await expect.element(card.getByText("Clean the build")).toBeVisible();
		await expect.element(card.getByRole("heading", { name: "Allow shell?" })).toBeVisible();
		await expect.element(screen.getByTestId("kilo-composer-input")).not.toBeInTheDocument();
		await screen.getByTestId("kilo-permission-always").click();

		expect(fake.permission.reply).toHaveBeenCalledWith({
			sessionID: CHAT,
			requestID: "per_1",
			decision: "always",
		});
		await expect.element(card).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-composer-input")).toBeVisible();
	});

	it("show the permission waiting when the chat opens", async () => {
		const { screen, fake } = await showPrompt({
			permissions: { [CHAT]: [permission("per_away", { resources: ["git grep maxBytes"] })] },
		});

		await expect.element(screen.getByText("git grep maxBytes")).toBeVisible();
		await screen.getByTestId("kilo-permission-once").click();
		expect(fake.permission.reply).toHaveBeenCalledWith(
			expect.objectContaining({ requestID: "per_away", decision: "once" }),
		);
	});

	it("leave another chat's prompts to that chat", async () => {
		const { screen, store } = await showPrompt();
		store.applyBatch([asked(permission("per_other", { sessionID: "ses_other" }))]);

		await expect.element(screen.getByTestId("kilo-composer-input")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-permission-card")).not.toBeInTheDocument();
	});

	it("accept once on Enter, and say why a reply failed", async () => {
		const { screen, store, fake } = await showPrompt();
		fake.permission.reply.mockRejectedValueOnce(new Error("Could not answer the permission."));
		store.applyBatch([asked(permission("per_3"))]);
		await expect.element(screen.getByTestId("kilo-permission-card")).toBeVisible();

		(document.activeElement as HTMLElement | null)?.blur();
		document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

		await expect
			.poll(() => fake.permission.reply.mock.calls.map(([input]) => input))
			.toContainEqual(expect.objectContaining({ requestID: "per_3", decision: "once" }));
		await expect.element(screen.getByText("Could not answer the permission.")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-permission-card")).toBeVisible();
	});

	it("leave Enter to the surface that owns it", async () => {
		const { screen, store, fake } = await showPrompt({
			messages: [userMessage("Go", { id: "msg_1" }), assistantMessage([subagentCall("Explore")])],
			childMessages: [userMessage("Look", { id: "msg_c1" })],
			scope: CHILD,
		});
		store.applyBatch([
			serverEvent("permission.asked", { ...permission("per_child", { sessionID: CHILD }) }),
		]);
		await expect.element(screen.getByTestId("kilo-permission-card")).toBeVisible();

		(document.activeElement as HTMLElement | null)?.blur();
		document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

		await expect.element(screen.getByTestId("kilo-permission-card")).toBeVisible();
		expect(fake.permission.reply).not.toHaveBeenCalled();
	});

	it("name the subagent that asked, and answer on its session", async () => {
		const { screen, store, fake } = await showPrompt({
			messages: [
				userMessage("Go", { id: "msg_1" }),
				assistantMessage([subagentCall("Explore the repo")]),
			],
			childMessages: [userMessage("Look", { id: "msg_c1" })],
		});
		store.applyBatch([
			serverEvent("permission.asked", { ...permission("per_child", { sessionID: CHILD }) }),
		]);

		const card = screen.getByTestId("kilo-permission-card");
		await expect.element(card.getByText("Subagent permission request")).toBeVisible();
		await expect
			.element(
				card.getByText("The subagent “Explore the repo” is requesting permission to use shell."),
			)
			.toBeVisible();
		await screen.getByTestId("kilo-permission-reject").click();

		expect(fake.permission.reply).toHaveBeenCalledWith({
			sessionID: CHILD,
			requestID: "per_child",
			decision: "reject",
		});
		await expect.element(card).not.toBeInTheDocument();
	});

	it("show only the scoped subagent's prompts in its pane", async () => {
		const { screen, store } = await showPrompt({
			messages: [userMessage("Go", { id: "msg_1" }), assistantMessage([subagentCall("Explore")])],
			childMessages: [userMessage("Look", { id: "msg_c1" })],
			scope: CHILD,
		});
		store.applyBatch([asked(permission("per_1", { resources: ["root only"] }))]);
		await expect.element(screen.getByTestId("kilo-composer-input")).toBeVisible();

		store.applyBatch([
			serverEvent("permission.asked", {
				...permission("per_2", { sessionID: CHILD, resources: ["child only"] }),
			}),
		]);
		await expect.element(screen.getByText("child only")).toBeVisible();
		await expect.element(screen.getByText("root only")).not.toBeInTheDocument();
	});

	it("stay hidden while Auto answers them, and show the ones that need the person", async () => {
		const host = await showPrompt({ autoApprove: true });
		await vi.waitFor(() =>
			expect(host.renderer.sdkFor("kilo.chat").domainObjects.get(AutoApprove)).not.toBeNull(),
		);
		await host.renderer
			.sdkFor("kilo.chat")
			.domainObjects.get(AutoApprove)!
			.methods.setMode({ mode: "auto" });

		host.store.applyBatch([asked(permission("per_auto", { resources: ["hidden ls"] }))]);
		host.store.applyBatch([
			asked(
				permission("per_escalate", {
					resources: ["sudo ls"],
					metadata: { sandboxEscalation: true },
				}),
			),
		]);

		await expect.element(host.screen.getByText("sudo ls")).toBeVisible();
		await expect.element(host.screen.getByText("hidden ls")).not.toBeInTheDocument();
	});

	it("tell the notifier which ones Auto answers, so only the rest sound", async () => {
		const host = await showPrompt({ autoApprove: true });
		await vi.waitFor(() =>
			expect(host.renderer.sdkFor("kilo.chat").domainObjects.get(AutoApprove)).not.toBeNull(),
		);
		const answeredForPerson = (metadata: Record<string, unknown> = {}) =>
			host.renderer.extensions.list(PermissionAutoAnswer).some((contribution) =>
				contribution.implementation?.({
					id: "per_1",
					chatId: CHAT,
					action: "external_directory",
					resources: ["/tmp/*"],
					metadata,
				}),
			);
		expect(answeredForPerson()).toBe(false);

		await host.renderer
			.sdkFor("kilo.chat")
			.domainObjects.get(AutoApprove)!
			.methods.setMode({ mode: "auto" });

		await expect.poll(() => answeredForPerson()).toBe(true);
		expect(answeredForPerson({ sandboxEscalation: true })).toBe(false);
	});

	it("offer only Allow once when Kilo has nothing to remember", async () => {
		const { screen, store, fake } = await showPrompt();
		store.applyBatch([asked(permission("per_2", { action: "edit" }))]);

		await expect.element(screen.getByTestId("kilo-permission-once")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-permission-always")).not.toBeInTheDocument();
		await screen.getByTestId("kilo-permission-reject").click();
		expect(fake.permission.reply).toHaveBeenCalledWith(
			expect.objectContaining({ requestID: "per_2", decision: "reject" }),
		);
	});

	it("show what permission renderers for the requesting tool add, with the call's arguments", async () => {
		const seen: PermissionDetailProps["request"][] = [];
		const InstallDetail = ({ request }: PermissionDetailProps) => {
			seen.push(request);
			const packages = (request.args as { packages?: string[] } | undefined)?.packages ?? [];
			return <p data-qa-id="acme-install-detail">Packages: {packages.join(", ")}</p>;
		};
		const installCall = runningTool("call_install", INSTALL_WIRE_NAME, { packages: ["numpy"] });
		const host = await showPrompt({
			messages: [
				userMessage("Install numpy", { id: "msg_1" }),
				assistantMessage([installCall], { id: "msg_2" }),
			],
			plugin: contributor(
				{
					"kilo.core/tool": [{ id: "install", title: "Install packages" }],
					"kilo.chat/permission-renderer": [
						{ id: "install", tools: [INSTALL_TOOL] },
						{ id: "elsewhere", tools: ["acme.tools/other"] },
					],
				},
				{
					main: {
						activate(sdk) {
							sdk.extensions.implement(
								Tool,
								"install",
								defineTool({
									description: "Installs packages.",
									input: z.object({ packages: z.array(z.string()) }),
									run: () => "Installed.",
								}),
							);
						},
					},
					web: {
						activate(sdk) {
							sdk.extensions.implement(PermissionRenderer, "install", {
								permissionTitle: () => "installing packages",
								PermissionDetail: InstallDetail,
								allowAlways: () => false,
							});
							sdk.extensions.implement(PermissionRenderer, "elsewhere", {
								permissionTitle: () => "running a command",
							});
						},
					},
				},
			),
		});

		host.store.applyBatch([
			asked(
				permission("per_install", {
					action: INSTALL_WIRE_NAME,
					resources: ["*"],
					save: ["*"],
					metadata: { channel: "conda-forge" },
					source: { type: "tool", messageID: "msg_2", id: "call_install" },
				}),
			),
		]);

		const card = host.screen.getByTestId("kilo-permission-card");
		await expect.element(card.getByText("Allow installing packages?")).toBeVisible();
		await expect
			.element(host.screen.getByTestId("acme-install-detail"))
			.toHaveTextContent("Packages: numpy");
		await expect.element(host.screen.getByTestId("kilo-permission-always")).not.toBeInTheDocument();
		expect(seen.at(-1)).toEqual({
			action: INSTALL_WIRE_NAME,
			toolKey: INSTALL_TOOL,
			resources: [],
			save: ["*"],
			metadata: { channel: "conda-forge" },
			args: { packages: ["numpy"] },
		});
	});

	it("show what permission renderers for a Kilo action add, matched on its name, not the card's label", async () => {
		const { screen, store } = await showPrompt({
			plugin: contributor(
				{ "kilo.chat/permission-renderer": [{ id: "run", actions: ["acme_execute"] }] },
				{
					web: {
						activate(sdk) {
							sdk.extensions.implement(PermissionRenderer, "run", {
								PermissionDetail: ({ request }: PermissionDetailProps) => (
									<p data-qa-id="acme-run-detail">{request.action}</p>
								),
							});
						},
					},
				},
			),
		});
		store.applyBatch([
			asked(
				permission("per_run", {
					action: "acme_execute",
					resources: ["notebook-1"],
					metadata: { toolName: "Run code" },
				}),
			),
		]);

		const card = screen.getByTestId("kilo-permission-card");
		await expect.element(card.getByText("Run code", { exact: true })).toBeVisible();
		await expect.element(screen.getByTestId("acme-run-detail")).toHaveTextContent("acme_execute");
	});

	it("hide the request's resources when a renderer summarizes its metadata instead", async () => {
		const { screen, store } = await showPrompt({
			plugin: contributor(
				{ "kilo.chat/permission-renderer": [{ id: "run", actions: ["acme_execute"] }] },
				{
					web: {
						activate(sdk) {
							sdk.extensions.implement(PermissionRenderer, "run", {
								showResources: () => false,
								PermissionDetail: ({ request }: PermissionDetailProps) => (
									<p data-qa-id="acme-run-detail">{String(request.metadata["notebook"])}</p>
								),
							});
						},
					},
				},
			),
		});
		store.applyBatch([
			asked(
				permission("per_run", {
					action: "acme_execute",
					resources: ["notebook-1"],
					save: ["notebook-1"],
					metadata: { toolName: "Run code", notebook: "analysis.ipynb" },
				}),
			),
		]);

		const card = screen.getByTestId("kilo-permission-card");
		await expect.element(screen.getByTestId("acme-run-detail")).toHaveTextContent("analysis.ipynb");
		await expect.element(card.getByText("notebook-1")).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-permission-always")).toBeVisible();
	});
});

describe("agent questions", () => {
	it("warn under a question's answers that a renderer flags", async () => {
		const { screen, store } = await showPrompt({
			plugin: contributor(
				{ "kilo.chat/permission-renderer": [{ id: "guard" }] },
				{
					web: {
						activate(sdk) {
							sdk.extensions.implement(PermissionRenderer, "guard", {
								optionWarning: (option) =>
									option.description?.includes("local file") ? "Risky." : undefined,
							});
						},
					},
				},
			),
		});
		store.applyBatch([
			formCreated(
				withoutCustomAnswers(
					questionForm(CHAT, [
						{
							question: "How should I install it?",
							header: "Install",
							options: [
								{ label: "From a channel", description: "conda-forge" },
								{ label: "From disk", description: "Install the local file" },
							],
						},
					]),
				),
			),
		]);

		await expect.element(screen.getByText("How should I install it?")).toBeVisible();
		await expect.element(screen.getByText("Risky.")).toBeVisible();
		expect(document.querySelectorAll('[data-slot="questionnaire-choice-warning"]')).toHaveLength(1);
	});

	it("show the question waiting when the chat opens", async () => {
		const { screen } = await showPrompt({
			forms: {
				[CHAT]: [
					questionForm(CHAT, [
						{
							question: "Which branch should I review?",
							header: "Branch",
							options: [{ label: "main", description: "The default branch" }],
						},
					]),
				],
			},
		});

		await expect.element(screen.getByText("Which branch should I review?")).toBeVisible();
	});

	it("are asked in place of the composer and answered through the store", async () => {
		const { screen, store, fake } = await showPrompt();
		const form = withoutCustomAnswers(
			questionForm(CHAT, [
				{
					question: "Which environment?",
					header: "Environment",
					options: [{ label: "Development", description: "Local services" }, "Staging"],
				},
			]),
		);
		store.applyBatch([formCreated(form)]);

		await expect.element(screen.getByText("Which environment?")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-composer-input")).not.toBeInTheDocument();
		document.querySelector<HTMLInputElement>('input[value="Development"]')!.click();
		await screen.getByRole("button", { name: "Submit" }).click();

		await expect.poll(() => fake.session.form.reply.mock.calls.length).toBe(1);
		expect(fake.session.form.reply.mock.calls[0]![0]).toMatchObject({
			sessionID: CHAT,
			formID: form.id,
		});
		await expect.element(screen.getByTestId("kilo-composer-input")).toBeVisible();
	});

	it("take a typed answer when the question allows one", async () => {
		const { screen, store } = await showPrompt();
		const form = questionForm(CHAT, [
			{ question: "Which branch?", header: "Branch", options: ["main"] },
		]);
		store.applyBatch([formCreated(form)]);
		const replyToQuestion = vi.spyOn(store, "replyToQuestion");

		await expect.element(screen.getByText("Which branch?")).toBeVisible();
		await screen.getByRole("textbox").last().fill("release");
		await screen.getByRole("button", { name: "Submit" }).click();

		await expect.poll(() => replyToQuestion.mock.calls[0]).toEqual([CHAT, form.id, [["release"]]]);
	});

	it("can be dismissed, and say why a reply failed", async () => {
		const { screen, store, fake } = await showPrompt();
		fake.session.form.cancel.mockRejectedValueOnce(new Error("Could not dismiss the question."));
		const form = questionForm(CHAT, [{ question: "Go on?", header: "Go", options: ["Yes"] }]);
		store.applyBatch([formCreated(form)]);

		await screen.getByRole("button", { name: "Dismiss" }).click();

		await expect.poll(() => fake.session.form.cancel.mock.calls.length).toBe(1);
		expect(fake.session.form.cancel).toHaveBeenCalledWith({ sessionID: CHAT, formID: form.id });
		await expect.element(screen.getByText("Could not dismiss the question.")).toBeVisible();
		await expect.element(screen.getByText("Go on?")).toBeVisible();
	});

	it("leave the plan follow-up to the plan card", async () => {
		const { screen, store } = await showPrompt();
		const followup = questionForm(CHAT, [
			{ question: "Ready to implement?", header: "Plan", options: ["Continue here"] },
		]);
		const kilocode = {
			options: { q0: { "Continue here": { labelKey: "plan.followup.answer.continue" } } },
		};
		store.applyBatch([formCreated({ ...followup, metadata: { ...followup.metadata, kilocode } })]);
		store.applyBatch([
			formCreated(
				questionForm(CHAT, [{ question: "Which file?", header: "File", options: ["a"] }]),
			),
		]);

		await expect.element(screen.getByText("Which file?")).toBeVisible();
		await expect.element(screen.getByText("Ready to implement?")).not.toBeInTheDocument();
	});
});
