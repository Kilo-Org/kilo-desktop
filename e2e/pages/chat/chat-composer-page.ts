import { readFileSync } from "node:fs";

import { expect } from "@playwright/test";
import {
	clear,
	click,
	expectElementToBeDisabled,
	expectElementToBeEnabled,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	expectElementToHaveCount,
	fill,
	getAttribute,
	getLocator,
	getLocatorByRole,
	getLocatorByTestId,
	getPage,
	pressLocatorKeyboard,
	pressSequentially,
	uploadFiles,
} from "@anaconda/playwright-utils";

import { boxOf } from "../../utils/boxes.js";
import { verifyNamedChromeButton } from "../../utils/chrome-controls.js";
import type { Locator } from "@playwright/test";
import {
	clearActiveWorkspace,
	createAndActivateWorkspace,
	kiloServerConnection,
	openNewSession,
	sessionListRow,
	type KiloServerConnection,
	waitForSessionStartedBySend,
} from "./agent-session.js";

/** Session setup plus a round trip through the packaged Kilo CLI to the mock chat-completions stub, not a real model's latency. */
const ASSISTANT_REPLY_TIMEOUT_MS = 20_000;
/** Kilo asks for the chat's title after the reply; kilo.work-sessions then takes the title over. */
export const SESSION_TITLED_TIMEOUT_MS = 30_000;

async function readRecordedTurnModels(connection: KiloServerConnection, title: string) {
	return getPage().evaluate(
		async ({ baseUrl, username, password, title }) => {
			const headers = { Authorization: `Basic ${btoa(`${username}:${password}`)}` };
			const get = async (path: string) => {
				const response = await fetch(`${baseUrl}${path}`, { headers, cache: "no-store" });
				if (!response.ok) throw new Error(`Kilo ${path} failed with ${response.status}`);
				return response.json();
			};
			type S = { id: string; title?: string; directory: string; time?: { created?: number } };
			type M = { info: { role: string; providerID?: string; modelID?: string } };
			const sessions = (await get("/experimental/session?roots=true&archived=true")) as S[];
			sessions.sort((a, b) => (b.time?.created ?? 0) - (a.time?.created ?? 0));
			const session = sessions.find((entry) => entry.title === title);
			if (!session) return [];
			const query = `?directory=${encodeURIComponent(session.directory)}`;
			const messages = (await get(`/session/${session.id}/message${query}`)) as M[];
			return messages
				.filter(({ info }) => info.role === "assistant")
				.map(({ info }) => `${info.providerID}/${info.modelID}`);
		},
		{ ...connection, title },
	);
}

/**
 * The chat composer: typing, sending, attachments, and the session a first
 * send starts. Before the first send it is the New Session page's session
 * starter; from then on, the opened session's Agent pane.
 */
export class ChatComposerPage {
	private readonly agentPane = () => getLocatorByTestId("kilo-agent-pane", { onlyVisible: true });
	private readonly starter = () => getLocatorByTestId("kilo-session-starter");
	// Exactly one shows at a time: the launcher and an open session's canvas
	// never share the window, and hidden ones are filtered out.
	private readonly composerRoot = () =>
		getLocatorByTestId("kilo-session-starter").or(this.agentPane());
	private readonly composerShell = () =>
		this.composerRoot().locator('[data-slot="aui_composer-shell"]');
	private readonly thread = () => getLocatorByTestId("kilo-chat-thread", { onlyVisible: true });
	private readonly composerDock = () => this.agentPane().getByTestId("kilo-composer-dock");
	private readonly composerFooter = () => this.agentPane().getByTestId("kilo-composer-footer");
	private readonly sessionMode = () =>
		this.composerFooter().getByTestId("kilo-composer-session-mode");
	private readonly messageInput = () => getLocatorByRole("textbox", { name: "Message input" });
	// The rich input's chips, e.g. a file mention or a server slash command.
	private readonly directiveChip = () =>
		this.composerRoot().locator('[data-slot="directive-text-chip"]');
	// assistant-ui renders this wrapper only while the composer holds an active `/` or `@` query.
	private readonly triggerMenu = () => getLocator('[data-slot="composer-trigger-popover"]');
	private readonly highlightedTriggerRow = () =>
		this.triggerMenu().locator('[role="option"][aria-selected="true"]');
	private readonly sendButton = () => getLocatorByTestId("kilo-composer-send");
	private readonly stopButton = () => this.composerRoot().getByTestId("kilo-composer-stop");
	private readonly queueToggle = () =>
		this.composerRoot().getByTestId("kilo-composer-queue-toggle");
	private readonly queueItems = () => this.composerRoot().getByTestId("kilo-composer-queue-item");
	private readonly queuePaused = () =>
		this.composerRoot().getByTestId("kilo-composer-queue-paused");
	private readonly queuePauseButton = () =>
		this.composerRoot().getByTestId("kilo-composer-queue-pause");
	private readonly userMessage = (text: string) =>
		this.thread().locator('[data-role="user"]').getByText(text, { exact: true });
	private readonly addAttachmentButton = () =>
		this.composerRoot().getByTestId("kilo-composer-action-attach");
	// The attach action creates this input on click and appends it to
	// `document.body` hidden (builtin-actions.tsx) — it carries no data-qa-id,
	// so it is targeted by its one stable attribute, deliberately unfiltered
	// by visibility.
	private readonly hiddenFileInput = () => getLocator('input[type="file"]', { onlyVisible: false });
	// Scoped to `.aui-composer-attachments` so these see only unsent composer
	// attachments, never a sent message's (`.aui-user-message-attachments-end`).
	// Specs attach one file per send, so strict mode throws if a future scenario
	// attaches more without disambiguating.
	private readonly attachmentRoots = () =>
		this.composerRoot().locator(".aui-composer-attachments .aui-attachment-root");
	// `AttachmentPrimitive.Root` renders the tile and its Remove button as
	// siblings, so both are addressed via the shared root.
	private readonly attachmentTile = () => this.attachmentRoots().locator(".aui-attachment-tile");
	// The Remove button's accessible name comes from TooltipIconButton's
	// sr-only span ("Remove file"), not an aria-label attribute.
	private readonly attachmentRemoveButton = () =>
		this.attachmentRoots().getByRole("button", { name: "Remove file" });
	private readonly chatMessageError = () => this.thread().getByTestId("chat-message-error");
	// All assistant messages in the thread; multi-turn callers filter by reply text.
	private readonly assistantMessage = () => this.thread().locator('[data-role="assistant"]');

	/** The New Session page's starter, in a fresh workspace for `folderPath`. */
	async openDraftInWorkspace(folderPath: string, name: string): Promise<void> {
		await createAndActivateWorkspace(folderPath, name);
		await this.openStarter();
		await expectElementToBeVisible(
			getLocatorByTestId("launcher-headline").getByText(name, { exact: true }),
			`The welcome headline should name the new session's workspace "${name}"`,
		);
	}

	/** The New Session page's starter, outside any workspace. */
	async openDraft(): Promise<void> {
		await clearActiveWorkspace();
		await this.openStarter();
	}

	/**
	 * The launcher stays mounted when New session is clicked on it, so a
	 * previous test's unsent text and attachments would still be in the
	 * starter. Opening it clears both.
	 */
	private async openStarter(): Promise<void> {
		await openNewSession();
		await clear(this.messageInput());
		await this.clearAttachments();
	}

	async typeMessage(text: string): Promise<void> {
		await fill(this.messageInput(), text);
	}

	/** Types one key at a time, so the rich input's `@` trigger sees the typing and opens its menu. */
	async typeMessageSequentially(text: string): Promise<void> {
		await pressSequentially(this.messageInput(), text);
	}

	/**
	 * Types `@query` into the composer and picks `fileName` from kilo.files'
	 * mention menu, leaving a chip in the composer for the send to resolve to
	 * the file's `@/path`.
	 */
	async mentionFile(query: string, fileName: string): Promise<void> {
		await this.typeMessageSequentially(`@${query}`);
		await click(getLocatorByRole("option", { name: fileName, exact: false }));
	}

	/** The composer holds a mention chip for `fileName`. */
	async verifyComposerMention(fileName: string): Promise<void> {
		await expectElementToContainText(this.directiveChip(), fileName, {
			message: `The composer should show a mention chip for "${fileName}"`,
		});
	}

	/** Sends what the composer holds, e.g. a mention chip added after its text. */
	async sendComposer(): Promise<void> {
		await click(this.sendButton());
	}

	async send(text: string): Promise<void> {
		await this.typeMessage(text);
		await click(this.sendButton());
	}

	async stopGenerating(): Promise<void> {
		await click(this.stopButton());
	}

	async stopGeneratingIfRunning(): Promise<void> {
		if (await this.stopButton().isVisible()) await this.stopGenerating();
	}

	async pressKey(key: string): Promise<void> {
		await pressLocatorKeyboard(this.messageInput(), key);
	}

	async verifyComposerHoldsText(text: string): Promise<void> {
		await expectElementToContainText(this.messageInput(), text, {
			message: `The composer should still hold "${text}" unsent`,
		});
	}

	/** The first send opened the session, and its transcript holds each of `lines` as a sent line. */
	async verifySessionStartedWithLines(lines: readonly string[]): Promise<void> {
		await waitForSessionStartedBySend();
		for (const line of lines) {
			await expectElementToContainText(this.thread().locator('[data-role="user"]'), line, {
				message: `The sent message should show "${line}" in the transcript`,
			});
		}
	}

	/**
	 * The welcome composer is still the draft and the launcher idle. A send
	 * marks the launcher busy (inert, aria-busy) as soon as it begins, so call
	 * this only after a later keystroke has landed in the composer: keys are
	 * processed in order, so a send that Enter started can't be read as idle.
	 */
	async verifyStillOnDraft(): Promise<void> {
		await expectElementToBeVisible(this.starter(), {
			message: "The New Session page's starter should still be showing",
		});
		await expectElementToHaveAttribute(getLocatorByTestId("launcher-body"), "aria-busy", "false", {
			message: "The launcher should be idle, not starting a session",
		});
		await expectElementToBeHidden(this.agentPane(), {
			message: "No session should have started",
		});
	}

	/**
	 * Types `/query` one key at a time, so the rich input sees the leading slash
	 * and opens Kilo's command menu filtered to `query`.
	 */
	async typeSlashQuery(query: string): Promise<void> {
		await this.typeMessageSequentially(`/${query}`);
	}

	/** The open `/` menu offers the command `name` with `description`, e.g. the CLI's `init`. */
	async verifySlashCommandListed(name: string, description: string): Promise<void> {
		await expectElementToContainText(
			getLocatorByRole("option", { name, exact: false }),
			description,
			{ message: `The slash menu should list "/${name}" with "${description}"` },
		);
	}

	/**
	 * Picks the command `name` from the open `/` menu, leaving its chip in the
	 * composer. The locator names the row rather than taking the menu's first
	 * match, which a catalog change could rerank.
	 */
	async chooseSlashCommand(name: string): Promise<void> {
		await click(getLocatorByRole("option", { name, exact: false }));
	}

	/** The composer holds a chip for the chosen `/name`, ready to send. */
	async verifyComposerCommand(name: string): Promise<void> {
		await expectElementToContainText(this.directiveChip(), name, {
			message: `The composer should show a "/${name}" chip`,
		});
	}

	async verifyComposerHasNoChip(): Promise<void> {
		await expectElementToHaveCount(this.directiveChip(), 0, {
			message: "The composer should hold no command or mention chip",
		});
	}

	/** The `/` or `@` menu is showing its rows. */
	async verifyTriggerMenuOpen(): Promise<void> {
		await expectElementToBeVisible(this.triggerMenu(), {
			message: "The composer's trigger menu should be open",
		});
	}

	/** The `/` or `@` menu is dismissed, e.g. after Escape. */
	async verifyTriggerMenuClosed(): Promise<void> {
		await expectElementToBeHidden(this.triggerMenu(), {
			message: "The composer's trigger menu should be closed",
		});
	}

	/** The menu row the keyboard would pick on Enter. */
	async verifyHighlightedMenuItem(label: string): Promise<void> {
		await expectElementToContainText(this.highlightedTriggerRow(), label, {
			message: `The menu's highlighted row should be "${label}"`,
		});
	}

	async verifyMenuItemNotHighlighted(label: string): Promise<void> {
		await expectElementToHaveAttribute(
			getLocatorByRole("option", { name: label, exact: false }),
			"aria-selected",
			"false",
			{ message: `The menu's "${label}" row should not be highlighted` },
		);
	}

	async verifyOneMenuItemHighlighted(): Promise<void> {
		await expectElementToHaveCount(this.highlightedTriggerRow(), 1, {
			message: "The menu should highlight exactly one row",
		});
	}

	/**
	 * The menu settled with nothing to offer, e.g. an unknown `/` command. Its
	 * resolved empty-state label (rather than the loading one) is what makes the
	 * zero row count meaningful.
	 */
	async verifyTriggerMenuHasNoRows(emptyLabel: string): Promise<void> {
		await expectElementToBeVisible(this.triggerMenu().getByText(emptyLabel, { exact: true }), {
			message: `The trigger menu should show "${emptyLabel}" once its results settle`,
		});
		await expectElementToHaveCount(this.triggerMenu().locator('[role="option"]'), 0, {
			message: "The trigger menu should show no rows",
		});
	}

	/**
	 * Clicks "Add attachment" (which synchronously creates and clicks a hidden
	 * file input) then sets the file on that input directly, bypassing the
	 * native OS file picker Playwright cannot drive.
	 */
	async addAttachment(filePath: string): Promise<void> {
		await click(this.addAttachmentButton());
		await uploadFiles(this.hiddenFileInput(), filePath, { onlyVisible: false });
	}

	/** Requires exactly one composer attachment. */
	async removeAttachment(): Promise<void> {
		await click(this.attachmentRemoveButton());
	}

	/**
	 * Playwright has no OS drag, so replay the browser drag the dropzone listens
	 * for (`dragenter`, `dragover`, `drop`, same DataTransfer holding a File
	 * built from the fixture's bytes), mirroring the composer's browser tests.
	 * The dropzone then reads `dataTransfer.files` and runs the same adapter
	 * path as the file picker.
	 */
	async dropAttachment(file: { path: string; name: string; mimeType?: string }): Promise<void> {
		const base64 = readFileSync(file.path).toString("base64");
		await this.composerShell().evaluate(
			(element, payload) => {
				const binary = atob(payload.base64);
				const bytes = new Uint8Array(binary.length);
				for (let index = 0; index < binary.length; index += 1) {
					bytes[index] = binary.charCodeAt(index);
				}
				const dataTransfer = new DataTransfer();
				dataTransfer.items.add(new File([bytes], payload.name, { type: payload.mimeType }));
				for (const type of ["dragenter", "dragover", "drop"]) {
					element.dispatchEvent(
						new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
					);
				}
			},
			{ base64, name: file.name, mimeType: file.mimeType ?? "" },
		);
	}

	/**
	 * Removes the composer attachment whose thumbnail is `pixelWidth` pixels
	 * wide. Two image tiles carry no filename in the DOM (it lives only in the
	 * tooltip) and their blob URLs are opaque, so the decoded thumbnail's own
	 * dimensions are the identity; the click runs in-page against the match.
	 */
	async removeAttachmentWithThumbnailWidth(pixelWidth: number): Promise<void> {
		// Tiles mount and decode their blob-URL thumbnails asynchronously, so a
		// first read can see no root, or `naturalWidth === 0`; retry the lookup.
		await expect(async () => {
			const removed = await this.attachmentRoots().evaluateAll((roots, expectedWidth) => {
				for (const root of roots) {
					const thumb = root.querySelector<HTMLImageElement>(".aui-attachment-tile-image");
					const remove = root.querySelector<HTMLButtonElement>(".aui-attachment-tile-remove");
					if (!thumb || !remove || thumb.naturalWidth !== expectedWidth) continue;
					remove.click();
					return true;
				}
				return false;
			}, pixelWidth);
			expect(removed, `A decoded ${pixelWidth}px-wide composer thumbnail should be removable`).toBe(
				true,
			);
		}).toPass({ timeout: 15_000 });
	}

	/** The launcher keeps a previous test's unsent attachments across New session. */
	private async clearAttachments(): Promise<void> {
		await this.attachmentRoots().evaluateAll((roots) => {
			for (const root of roots) {
				root.querySelector<HTMLButtonElement>(".aui-attachment-tile-remove")?.click();
			}
		});
		await this.verifyAttachmentCount(0);
	}

	async verifySendFailureVisible(expectedMessage: string): Promise<void> {
		await expectElementToBeVisible(this.chatMessageError(), {
			message: "The failed prompt should show the chat error banner",
		});
		await expectElementToContainText(
			this.chatMessageError().locator(".aui-message-error-message"),
			expectedMessage,
			{ message: `The chat error should explain "${expectedMessage}"` },
		);
	}

	async verifyAttachControl(): Promise<void> {
		await verifyNamedChromeButton("Add attachment");
	}

	async verifySendAccessibleName(): Promise<void> {
		await expectElementToHaveAttribute(this.sendButton(), "aria-label", "Send message", {
			message: 'Send should expose the accessible name "Send message"',
		});
	}

	async clearComposer(): Promise<void> {
		await clear(this.messageInput());
	}

	/** Each chrome control renders exactly once, inside the window and unobscured. */
	async verifyComposerControlsInBounds(): Promise<void> {
		const controls: Array<[string, Locator]> = [
			["attach", this.addAttachmentButton()],
			["send", this.sendButton()],
			["agent", getLocatorByTestId("kilo-agent-selector-trigger", { onlyVisible: true })],
			["model", getLocatorByTestId("kilo-model-selector-trigger", { onlyVisible: true })],
			["approval", getLocatorByTestId("kilo-approval-selector-trigger", { onlyVisible: true })],
		];
		for (const [name, control] of controls) {
			await expectElementToHaveCount(control, 1, {
				message: `Exactly one ${name} control should render`,
			});
			const usable = await control.evaluate((element) => {
				const rect = element.getBoundingClientRect();
				const hit = document.elementFromPoint(
					rect.left + rect.width / 2,
					rect.top + rect.height / 2,
				);
				const inWindow =
					rect.left >= 0 &&
					rect.top >= 0 &&
					rect.right <= window.innerWidth &&
					rect.bottom <= window.innerHeight;
				return inWindow && hit !== null && (hit === element || element.contains(hit));
			});
			expect(usable, `The ${name} control should sit inside the window and not be obscured`).toBe(
				true,
			);
		}
	}

	async verifySendDisabled(): Promise<void> {
		await expectElementToBeDisabled(this.sendButton(), {
			message: "Send should be disabled while the composer is empty",
		});
	}

	async verifySendEnabled(): Promise<void> {
		await expectElementToBeEnabled(this.sendButton(), {
			message: "Send should be enabled once the composer has text",
		});
	}

	/** The first send replaced the starter with exactly one Agent pane and one transcript. */
	async verifySingleActiveChat(): Promise<void> {
		await expectElementToHaveCount(this.starter(), 0, {
			message: "The starter should be gone once the chat is active",
		});
		await expectElementToHaveCount(this.agentPane(), 1, {
			message: "Exactly one Agent pane should show the active chat",
		});
		await expectElementToHaveCount(
			getLocatorByTestId("kilo-chat-thread", { onlyVisible: true }),
			1,
			{
				message: "Exactly one chat transcript should be visible",
			},
		);
	}

	/** The dock closes the pane bottom, clears the messages, and its footer sits below the composer. */
	async verifyActiveChatLayout(): Promise<void> {
		const pane = await boxOf(this.agentPane(), "The Agent pane");
		const dock = await boxOf(this.composerDock(), "The composer dock");
		const composer = await boxOf(this.composerShell(), "The composer");
		const footer = await boxOf(this.composerFooter(), "The composer footer");
		const user = await boxOf(this.thread().locator('[data-role="user"]'), "The user message");
		const reply = await boxOf(this.assistantMessage(), "The assistant reply");
		const viewport = await getPage().evaluate(() => ({
			width: window.innerWidth,
			height: window.innerHeight,
		}));

		expect(
			dock.y,
			"The composer dock should sit in the bottom part of the Agent pane",
		).toBeGreaterThan(pane.y + pane.height * 0.6);
		const outerDock = await boxOf(
			this.composerDock().locator("xpath=../.."),
			"The composer dock including its bottom padding",
		);
		expect(
			Math.abs(outerDock.y + outerDock.height - (pane.y + pane.height)),
			"The composer dock should reach the Agent pane bottom",
		).toBeLessThanOrEqual(1);
		expect(composer.x, "The composer should start inside the window").toBeGreaterThanOrEqual(0);
		expect(composer.y, "The composer should start inside the window").toBeGreaterThanOrEqual(0);
		expect(
			composer.x + composer.width,
			"The composer should end inside the window",
		).toBeLessThanOrEqual(viewport.width);
		expect(
			composer.y + composer.height,
			"The composer should end inside the window",
		).toBeLessThanOrEqual(viewport.height);
		expect(
			dock.y,
			"The transcript's last message should end above the composer dock",
		).toBeGreaterThanOrEqual(Math.max(user.y + user.height, reply.y + reply.height));
		expect(footer.y, "The footer should sit below the composer").toBeGreaterThanOrEqual(
			composer.y + composer.height,
		);
		expect(
			footer.y + footer.height,
			"The footer should stay inside the Agent pane",
		).toBeLessThanOrEqual(pane.y + pane.height + 1);
		await expectElementToBeVisible(this.sessionMode(), "The footer should show the session mode");
	}

	/** The first send started the session and its chat: the session opened with the message in its transcript. */
	async verifyChatStarted(text: string): Promise<void> {
		await waitForSessionStartedBySend();
		await expectElementToBeVisible(
			this.userMessage(text),
			`"${text}" should show in the transcript`,
		);
		await expectElementToBeHidden(getLocatorByRole("alert").getByText("Could not start the chat"), {
			message: "Starting the chat should not fail",
		});
	}

	/** Requires the session to be open (after `verifyChatStarted`). */
	async verifySessionInWorkspace(name: string): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByTestId("session-breadcrumb").getByText(name, { exact: true }),
			`The session header should name the session's workspace "${name}"`,
		);
	}

	async verifyAttachmentCount(count: number): Promise<void> {
		await expectElementToHaveCount(this.attachmentRoots(), count, {
			message: `Composer should show ${count} attachment tile(s)`,
		});
	}

	async verifyAttachmentVisible(): Promise<void> {
		await expectElementToBeVisible(
			this.attachmentTile(),
			"Composer should show an attachment tile",
		);
	}

	/** The stub's reply rendered on an assistant message — the send reached the model and the reply round-tripped into the thread. */
	async verifyAssistantReplyVisible(replyText: string): Promise<void> {
		const reply = this.assistantMessage().filter({ hasText: replyText });
		await expectElementToContainText(reply, replyText, {
			message: `Assistant message should contain the stub's reply "${replyText}"`,
			timeout: ASSISTANT_REPLY_TIMEOUT_MS,
		});
	}

	/** Types `text` and presses Enter twice back-to-back, before the first turn can settle. */
	async sendWithDoubleEnter(text: string): Promise<void> {
		await this.typeMessage(text);
		await this.pressKey("Enter");
		await this.pressKey("Enter");
	}

	/**
	 * The composer still holds `expected` exactly as typed, whitespace
	 * included — raw `textContent` because `getText` trims it away.
	 */
	async verifyComposerKeepsDraft(expected: string): Promise<void> {
		const draft = await this.messageInput().evaluate((element) => element.textContent ?? "");
		expect(draft, "The composer should keep its whitespace draft").toBe(expected);
	}

	/** Nothing waits in the composer's queue shelf. */
	async verifyQueueEmpty(): Promise<void> {
		await expectElementToHaveCount(getLocatorByTestId("kilo-composer-queue"), 0, {
			message: "No prompt should be waiting in the composer queue",
		});
	}

	/** The chat is mid-turn: Stop generating shows and Send is gone. */
	async verifyChatWorking(): Promise<void> {
		await expectElementToBeVisible(this.stopButton(), {
			message: "Stop generating should show while the turn runs",
		});
		await expectElementToBeHidden(this.sendButton(), {
			message: "Send should hide while the turn runs",
		});
	}

	/** The chat is idle: Send is back and Stop generating is gone, so another turn can start. */
	async verifyChatIdle(): Promise<void> {
		await expectElementToBeVisible(this.sendButton(), { message: "Send should return when idle" });
		await expectElementToBeHidden(this.stopButton(), { message: "Stop should hide when idle" });
	}

	/** Waits for the previous turn to settle, sends a follow-up in the open chat and waits for its reply. */
	async sendFollowUp(prompt: string, reply: string): Promise<void> {
		await this.verifyChatIdle();
		await this.typeMessage(prompt);
		await click(this.sendButton());
		await expectElementToBeVisible(
			this.userMessage(prompt),
			`"${prompt}" should be in the transcript`,
		);
		await this.verifyAssistantReplyVisible(reply);
	}

	/** The busy composer shows Stop and the running turn's working marker while Send is hidden. */
	async verifyChatBusy(): Promise<void> {
		await expectElementToBeVisible(this.stopButton(), {
			message: "Stop generating should appear while the assistant is working",
		});
		await expectElementToBeVisible(this.thread().getByTestId("kilo-turn-working"), {
			message: "The running turn should be marked working",
		});
		await expectElementToBeVisible(
			getLocatorByTestId("chat-pane-tabs", { onlyVisible: true }).getByRole("status", {
				name: "Working",
			}),
			{ message: "The chat pane tab should report the chat working" },
		);
		await expectElementToBeHidden(this.sendButton(), {
			message: "Send should hide while the assistant is working",
		});
	}

	/** Types a follow-up into the busy composer and submits it with Enter once. */
	async queueFollowUpWhileBusy(prompt: string): Promise<void> {
		await this.typeMessage(prompt);
		await this.pressKey("Enter");
	}

	/** The queue holds exactly one item carrying `prompt`. */
	async verifyQueuedFollowUp(prompt: string): Promise<void> {
		await expectElementToContainText(this.queueToggle(), "1 queued", {
			message: "The queue toggle should report one queued item",
		});
		await expectElementToHaveCount(this.queueItems(), 1, {
			message: "The queue should hold exactly one item",
		});
		await expectElementToContainText(this.queueItems(), prompt, {
			message: `The queued item should carry "${prompt}"`,
		});
	}

	/** Pauses through the queue control, proving the item reached main's queue before Stop. */
	async pauseQueuedFollowUp(): Promise<void> {
		await expect(async () => {
			if (!(await this.queuePaused().isVisible())) await click(this.queuePauseButton());
			await expectElementToBeVisible(this.queuePaused(), {
				message: "Pausing the queue should hold the queued follow-up",
				timeout: 1_000,
			});
		}).toPass({ timeout: 15_000 });
	}

	/** Activates Stop, waits for idle, and confirms the queued follow-up was paused. */
	async stopWorkingTurn(): Promise<void> {
		await click(this.stopButton());
		await this.verifyChatIdle();
		await expectElementToBeVisible(this.queuePaused(), {
			message: "Stopping the turn should pause the queued follow-up",
		});
	}

	/** Resumes the paused queue; optionally waits for its item to leave the shelf once dispatched. */
	async resumeQueue(expectDrained: boolean): Promise<void> {
		await click(this.queuePauseButton());
		await expectElementToBeHidden(this.queuePaused(), {
			message: "Resuming the queue should clear its paused state",
		});
		if (!expectDrained) return;
		await expectElementToHaveCount(this.queueToggle(), 0, {
			message: "The queue toggle should disappear once the queued follow-up is dispatched",
		});
	}

	/** Each prompt appears as a user message once and `reply` appears as one assistant reply. */
	async verifyUniqueTranscript(prompts: readonly string[], reply: string): Promise<void> {
		for (const prompt of prompts) {
			await expectElementToHaveCount(this.userMessage(prompt), 1, {
				message: `"${prompt}" should appear once as a user message`,
			});
		}
		await expectElementToHaveCount(this.assistantMessage().filter({ hasText: reply }), 1, {
			message: `The assistant reply "${reply}" should appear exactly once`,
		});
	}

	/** Waits for idle, sends a follow-up the stub rejects, and checks its user message, error banner and idle composer. */
	async sendFailingFollowUp(prompt: string, expectedError: string): Promise<void> {
		await this.verifyChatIdle();
		await this.typeMessage(prompt);
		await click(this.sendButton());
		await expectElementToBeVisible(
			this.userMessage(prompt),
			`"${prompt}" should show in the transcript`,
		);
		await this.verifySendFailureVisible(expectedError);
		await this.verifyChatIdle();
	}

	/** These user and assistant messages are each shown once, in this DOM order. */
	async verifyTranscriptOrder(
		entries: ReadonlyArray<{ role: "user" | "assistant"; text: string }>,
	): Promise<void> {
		const messages = this.thread().locator('[data-role="user"], [data-role="assistant"]');
		await expectElementToHaveCount(messages, entries.length, {
			message: `The thread should hold ${entries.length} user and assistant messages`,
		});
		for (const { role, text } of entries) {
			await expectElementToHaveCount(
				this.thread().locator(`[data-role="${role}"]`).filter({ hasText: text }),
				1,
				{ message: `The thread should show "${text}" once as a ${role} message` },
			);
		}
		await expectElementToContainText(
			messages,
			entries.map(({ text }) => text),
			{ message: "Messages should appear in the order they were sent" },
		);
	}

	/** One user message and one assistant reply per turn, in the order they were sent. */
	async verifyConversationOrder(
		turns: ReadonlyArray<{ prompt: string; reply: string }>,
	): Promise<void> {
		const messages = this.thread().locator('[data-role="user"], [data-role="assistant"]');
		await expectElementToHaveCount(messages, turns.length * 2, {
			message: `The thread should hold ${turns.length} user turns and ${turns.length} assistant replies`,
		});
		await expectElementToContainText(
			messages,
			turns.flatMap(({ prompt, reply }) => [prompt, reply]),
			{ message: "Prompts and replies should appear in the order they were sent" },
		);
	}

	/**
	 * The work session took its chat's title: its session list row and the
	 * open session's header name it. Requires the session to be open.
	 */
	async verifySessionTitled(title: string): Promise<void> {
		await expectElementToBeVisible(sessionListRow(title), {
			message: `The session list should name the session "${title}" after its chat's title`,
			timeout: SESSION_TITLED_TIMEOUT_MS,
		});
		await expectElementToBeVisible(
			getLocatorByTestId("session-breadcrumb").getByText(title, { exact: true }),
			`The session header should name the session "${title}"`,
		);
	}

	/** The session list shows one row for the open chat, not one per turn. */
	async verifySessionListedOnce(title: string): Promise<void> {
		await expectElementToHaveCount(sessionListRow(title), 1, {
			message: `The session list should show exactly one row named "${title}"`,
		});
	}

	/** The chat titled `title` recorded `expectedModels` on its assistant turns, in order.
	 *  Models are compared as `${providerID}/${modelID}` option ids. */
	async verifyRecordedTurnModels(title: string, expectedModels: readonly string[]): Promise<void> {
		const connection = await kiloServerConnection();
		await expect
			.poll(() => readRecordedTurnModels(connection, title), {
				timeout: 15_000,
				message: `Chat "${title}" should record its turn models`,
			})
			.toEqual(expectedModels);
	}

	private readonly chatTab = (title: string) =>
		getLocatorByRole("tab", { name: title, exact: true });

	/** The chat's tab in the pane tab strip: named after the chat and reported as selected or not. */
	async verifyChatTab(title: string, selected: boolean): Promise<void> {
		const tab = this.chatTab(title);
		await expectElementToBeVisible(tab, `The "${title}" chat tab should be in the tab strip`);
		await expectElementToHaveAttribute(tab, "aria-selected", String(selected), {
			message: `The "${title}" chat tab should ${selected ? "" : "not "}be reported as selected`,
		});
	}

	/** The chat tab's controls (pop out and close) and the strip's "+", by accessible name. */
	async verifyChatTabControls(title: string): Promise<void> {
		await verifyNamedChromeButton(`Pop out ${title}`);
		await verifyNamedChromeButton(`Close ${title}`);
		await verifyNamedChromeButton("Add tab");
	}

	/** Activates the tab strip's "+" and launches an Agent pane as a new tab beside the chat. */
	async addAgentTab(kindId: string): Promise<void> {
		await click(getLocatorByTestId("chat-pane-add-tab"));
		await click(getLocatorByTestId(`chat-pane-add-menu-${kindId}`));
	}

	/** Closes the tab named `title` through its own close control; another tab takes over. */
	async closeChatTab(title: string): Promise<void> {
		const qaId = (await getAttribute(this.chatTab(title), "data-qa-id")) ?? "";
		if (!qaId.startsWith("chat-pane-tab-")) throw new Error(`Unexpected chat tab id "${qaId}"`);
		await click(getLocatorByTestId(`chat-pane-close-tab-${qaId.slice("chat-pane-tab-".length)}`));
		await expectElementToHaveCount(this.chatTab(title), 0, {
			message: `The "${title}" chat tab should close`,
		});
	}
}
