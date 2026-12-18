import { createServer } from "node:net";

import type { ElectronApplication } from "@playwright/test";
import { expect } from "@playwright/test";

import {
	click,
	expectElementToBeDisabled,
	expectElementToBeEnabled,
	expectElementToBeHidden,
	expectElementToBeInViewport,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	expectElementToHaveCount,
	fill,
	focus,
	getAttribute,
	getLocatorByTestId,
	hover,
	pressLocatorKeyboard,
	pressPageKeyboard,
} from "@anaconda/playwright-utils";
import { getPage } from "@anaconda/playwright-utils/page-utils";

import { accountData } from "../../testdata/account.js";
import { notebookData, notebookLocators, NOTEBOOK_KIND } from "../../testdata/notebook/notebook.js";
import {
	removeWorkSession,
	renameWorkSession,
	waitForSessionStartedBySend,
} from "../chat/agent-session.js";
import { ChatComposerPage } from "../chat/chat-composer-page.js";
import { ChatModelSelectorPage } from "../chat/chat-model-selector-page.js";
import {
	ChatStubProviderPage,
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../chat/chat-stub-provider-page.js";
import { FilesPage } from "../files/files-page.js";
import { KeyboardShortcutsPage } from "../shell/keyboard-shortcuts-page.js";
import { SettingsPage } from "../shell/settings-page.js";
import { SessionListPage } from "../work-sessions/session-list-page.js";
import { NewWorkSessionPage } from "../work-sessions/new-work-session-page.js";

/**
 * The first notebook in a worker waits for its runtime check, and for a new
 * untitled notebook the environment preparation before it, so its frame can
 * take far longer than the default assertion timeout.
 */
const FRAME_APPEARS_TIMEOUT_MS = 180_000;

/** The embedded notebook boots its kernel inside the frame after the frame itself mounts. */
const NOTEBOOK_BOOT_TIMEOUT_MS = 120_000;

/**
 * The unavailable-endpoint app reports the failure after its attach probe; a
 * retry runs that probe again before the error returns.
 */
const RUNTIME_ERROR_TIMEOUT_MS = 45_000;

/** A workspace seeded for the file-backed notebook cases. */
export interface NotebookWorkspace {
	readonly path: string;
	readonly name: string;
	readonly fileName: string;
}

/**
 * Page object for kilo.notebook's Notebook panes: the launcher tile, the pane
 * tab, the frame, and the states it swaps that frame for. The launcher tile
 * starts a new session; in an open session the header's + menu and the
 * Open notebook command add a pane beside the current ones.
 */
export class NotebookPage {
	readonly #shortcuts: KeyboardShortcutsPage;
	readonly #files = new FilesPage();
	readonly #newWorkSession = new NewWorkSessionPage();
	readonly #sessionList = new SessionListPage();
	readonly #composer = new ChatComposerPage();
	readonly #chatSettings = new ChatStubProviderPage();
	readonly #settings = new SettingsPage();
	readonly #modelSelector = new ChatModelSelectorPage();
	readonly #createdSessionIds: string[] = [];

	constructor(readonly electronApp: ElectronApplication) {
		this.#shortcuts = new KeyboardShortcutsPage(electronApp);
	}

	// --- Locators ---

	private readonly launcher = () => getLocatorByTestId(notebookLocators.launcher);
	private readonly launcherEntry = () => getLocatorByTestId(`launcher-pane-${NOTEBOOK_KIND}`);
	private readonly launcherShortcut = () =>
		this.launcherEntry().getByTestId("launcher-pane-shortcut");
	private readonly launcherHeadline = () => getLocatorByTestId("launcher-headline");
	private readonly workbench = () =>
		getLocatorByTestId(notebookLocators.sessionWorkbench, { onlyVisible: true });
	private readonly pane = (paneId: string) => getLocatorByTestId(`chat-pane-${paneId}`);
	private readonly tab = (paneId: string) => getLocatorByTestId(`chat-pane-tab-${paneId}`);
	private readonly addPane = () => getLocatorByTestId(notebookLocators.addPane);
	private readonly launchPane = () => getLocatorByTestId(`chat-pane-launch-${NOTEBOOK_KIND}`);
	private readonly arrangement = () => getLocatorByTestId(notebookLocators.arrangement);
	private readonly closeMenu = () => getLocatorByTestId("pane-tab-menu-close");
	private readonly copyPathItem = () => getLocatorByTestId(notebookData.copyPath.itemTestId);
	private readonly frame = (paneId: string) =>
		this.pane(paneId).getByTestId(notebookLocators.frame);
	private readonly runtimeError = () => this.workbench().getByTestId(notebookLocators.runtimeError);
	private readonly frameBody = (paneId: string) => this.frame(paneId).contentFrame();
	private readonly settingsRoot = () => getLocatorByTestId(notebookLocators.settings);
	private readonly settingsSwitch = (id: string) => getLocatorByTestId(id);
	/** The one status the editor shows for its kernel; a second match is a real ambiguity, not something to pick from. */
	private readonly kernelStatus = (paneId: string) =>
		this.frameBody(paneId).getByRole("status", { name: notebookData.frameUi.kernelStatus });
	private readonly runtimeRetry = () => this.workbench().getByTestId(notebookLocators.runtimeRetry);

	// --- Steps and assertions ---

	async openLauncher(): Promise<void> {
		await click(getLocatorByTestId("new-chat"));
		await expectElementToBeVisible(this.launcher(), "New session should open the launcher");
	}

	async verifyNotebookAvailable(): Promise<void> {
		const entry = this.launcherEntry();
		await expectElementToBeVisible(entry, "The launcher should offer a Notebook pane");
		await expectElementToBeEnabled(entry, {
			message: "A signed-in user should be able to open a notebook",
			timeout: accountData.settledTimeoutMs,
		});
	}

	/** The launcher tile names the pane and shows its chord once hovered. */
	async verifyLauncherCard(): Promise<void> {
		const entry = this.launcherEntry();
		await expectElementToBeVisible(entry, "The launcher should offer a Notebook pane");
		await expectElementToBeEnabled(entry, {
			message: "A signed-in user should be able to open a notebook",
			timeout: accountData.settledTimeoutMs,
		});
		await expectElementToContainText(entry, notebookData.title, {
			message: "The Notebook tile should display its title",
		});
		const shortcutOpacity = (): Promise<number> =>
			this.launcherShortcut().evaluate((element) => Number(getComputedStyle(element).opacity));
		await hover(this.launcherHeadline());
		await expect
			.poll(shortcutOpacity, {
				message: "The Notebook tile's shortcut should stay hidden until the tile is hovered",
			})
			.toBeLessThan(0.1);
		await hover(entry);
		await expect
			.poll(shortcutOpacity, {
				message: "Hovering the Notebook tile should reveal its open shortcut",
			})
			.toBeGreaterThan(0.9);
	}

	/** Starts a session with a notebook from the launcher tile; returns the pane id. */
	async launchNotebook(): Promise<string> {
		const existing = await this.#paneTabIds();
		await expectElementToBeEnabled(this.launcherEntry(), {
			message: "A signed-in user should be able to open a notebook",
			timeout: accountData.settledTimeoutMs,
		});
		await click(this.launcherEntry());
		await expectElementToBeVisible(
			this.workbench(),
			"Choosing Notebook should open a session with a notebook",
		);
		await this.#rememberSession();
		return this.#waitForNewPaneId(existing);
	}

	/** Starts a session with a notebook from the tile's Enter shortcut; returns the pane id. */
	async launchNotebookWithKeyboard(): Promise<string> {
		const existing = await this.#paneTabIds();
		await expectElementToBeVisible(
			this.launcherEntry(),
			"The launcher should offer a Notebook pane",
		);
		await focus(this.launcherEntry());
		await pressLocatorKeyboard(this.launcherEntry(), "Enter");
		await expectElementToBeVisible(
			this.workbench(),
			"Enter on the Notebook tile should open a session with a notebook",
		);
		await this.#rememberSession();
		return this.#waitForNewPaneId(existing);
	}

	/** In an open session, the palette and the shortcut list both name the open command and its chord. */
	async verifyCommandEntry(): Promise<void> {
		await this.#shortcuts.openCommandPalette();
		await this.#shortcuts.verifyPaletteLists(notebookData.command.key);
		const item = getLocatorByTestId(`command-palette-item-${notebookData.command.key}`);
		await expectElementToContainText(item, notebookData.command.title, {
			message: "The palette should title the notebook command",
		});
		await expectElementToContainText(item, notebookData.command.shortcut, {
			message: "The palette should show the notebook command's shortcut",
		});
		await this.#shortcuts.closeCommandPalette();
		await expectElementToHaveCount(getLocatorByTestId("command-palette"), 0, {
			message: "Escape should unmount the command palette",
		});
		await this.#shortcuts.openCheatSheet();
		await this.#shortcuts.verifyCheatSheetLists(notebookData.command.key);
		await this.#shortcuts.closeCheatSheet();
		await expectElementToHaveCount(getLocatorByTestId("keyboard-shortcuts-dialog"), 0, {
			message: "Escape should unmount the shortcut list",
		});
	}

	/** Starts an empty session, where the open command's conditions hold. */
	async startEmptySession(): Promise<void> {
		await this.#newWorkSession.openAndStartEmptySession();
		await this.#rememberSession();
	}

	/** Runs Open notebook from the palette in the open session; returns the new pane id. */
	async openNotebookFromCommand(): Promise<string> {
		const existing = await this.#paneTabIds();
		await this.#shortcuts.openCommandPalette();
		await click(getLocatorByTestId(`command-palette-item-${notebookData.command.key}`));
		// The shortcut guard ignores keys while any dialog content is still mounted.
		await expectElementToHaveCount(getLocatorByTestId("command-palette"), 0, {
			message: "The command palette should unmount once a command runs",
		});
		return this.#waitForNewPaneId(existing);
	}

	/**
	 * The tab and its accessible close control. `title` is checked only when
	 * known: an untitled notebook takes its title from the frame once it
	 * connects, so callers that assert before that leave it out.
	 */
	async verifyTabChrome(paneId: string, title?: string | RegExp): Promise<void> {
		const tab = this.tab(paneId);
		await expectElementToBeVisible(tab, "The notebook tab should be visible");
		if (title !== undefined) {
			await expectElementToContainText(tab, title, {
				message: "The notebook tab should display its title",
			});
		}
		const close = getLocatorByTestId(`chat-pane-close-tab-${paneId}`);
		await expectElementToBeVisible(close, "The notebook tab should offer a close control");
		await expectElementToHaveAttribute(close, "aria-label", /^Close \S/, {
			message: "The notebook tab's close control should have an accessible name",
		});
	}

	/** A file-backed tab's menu offers Copy path. */
	async verifyTabMenuOffersCopyPath(paneId: string): Promise<void> {
		await click(this.tab(paneId), { button: "right" });
		await expectElementToBeVisible(this.closeMenu(), "The tab menu should open");
		await expectElementToBeVisible(
			this.copyPathItem(),
			"A file-backed notebook tab should offer Copy path",
		);
		await pressPageKeyboard("Escape");
	}

	/** An untitled notebook has no file, so its tab menu has no Copy path. */
	async verifyTabMenuOmitsCopyPath(paneId: string): Promise<void> {
		await click(this.tab(paneId), { button: "right" });
		await expectElementToBeVisible(this.closeMenu(), "The tab menu should open");
		await expectElementToHaveCount(this.copyPathItem(), 0, {
			message: "An untitled notebook tab should not offer Copy path",
		});
		await pressPageKeyboard("Escape");
	}

	/** Opens a workspace file in a session; a .ipynb opens through the notebook opener. */
	async openFileNotebook(workspace: NotebookWorkspace, fileName: string): Promise<string> {
		await this.#files.startSessionInWorkspace(workspace.path, workspace.name);
		await this.#rememberSession();
		await this.#files.openFilesPane();
		const existing = await this.#paneTabIds();
		await this.#files.clickFileInTree(fileName);
		return this.#waitForNewPaneId(existing);
	}

	/** The runtime error card explains the failure and re-checks when asked to try again. */
	async verifyRuntimeUnavailable(socketPath: string): Promise<void> {
		await this.openLauncher();
		await this.launchNotebook();
		await expectElementToBeVisible(
			this.workbench().getByText(notebookData.states.runtimeErrorTitle, { exact: true }),
			{
				message: "The pane should title the runtime failure",
				timeout: RUNTIME_ERROR_TIMEOUT_MS,
			},
		);
		await expectElementToBeVisible(this.runtimeError(), {
			message: "The pane should explain why the runtime is unavailable",
			timeout: RUNTIME_ERROR_TIMEOUT_MS,
		});
		await expectElementToBeVisible(this.runtimeRetry(), {
			message: "The pane should offer Try again",
			timeout: RUNTIME_ERROR_TIMEOUT_MS,
		});
		await expectElementToHaveCount(this.workbench().getByTestId(notebookLocators.frame), 0, {
			message: "An unavailable runtime should not frame the notebook",
		});
		let connections = 0;
		const server = createServer((socket) => {
			connections++;
			server.close();
			socket.destroy();
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(socketPath, resolve);
		});
		try {
			await click(this.runtimeRetry());
			await expect
				.poll(() => connections, { message: "Try again should probe the runtime endpoint" })
				.toBeGreaterThan(0);
		} finally {
			if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
		}
		await expectElementToBeVisible(this.runtimeError(), {
			message: "Try again should keep the error while the runtime stays unavailable",
			timeout: RUNTIME_ERROR_TIMEOUT_MS,
		});
	}

	/** The embedded notebook is mounted. */
	async verifyFrameVisible(paneId: string): Promise<void> {
		await expectElementToBeVisible(this.frame(paneId), {
			message: "The notebook should show its embedded interface",
			timeout: FRAME_APPEARS_TIMEOUT_MS,
		});
	}

	/** The frame is mounted and the notebook app has drawn its cell control. */
	async verifyFrameReady(paneId: string): Promise<void> {
		const frame = this.frame(paneId);
		await expectElementToBeVisible(frame, {
			message: "The notebook should show its embedded interface",
			timeout: FRAME_APPEARS_TIMEOUT_MS,
		});
		await expectElementToBeVisible(
			frame.contentFrame().getByRole("button", { name: "Add code cell", exact: true }),
			{
				message: "The embedded notebook should show its code-cell control",
				timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
			},
		);
	}

	/** The notebook settles into a frame or reports why it could not open. */
	async verifyNotebookFrame(): Promise<void> {
		const view = this.workbench().getByTestId(notebookLocators.view);
		const frame = view.getByTestId(notebookLocators.frame);
		const error = view.getByTestId(notebookLocators.runtimeError);
		const placeholder = view.getByTestId("notebook-placeholder");
		const openError = view.getByTestId(notebookLocators.fileOpenError);
		await expectElementToBeVisible(frame.or(error).or(placeholder).or(openError), {
			message: "The notebook should finish opening or report why it could not start",
			timeout: FRAME_APPEARS_TIMEOUT_MS,
		});
		for (const failure of [error, placeholder, openError]) {
			const reason = (await failure.isVisible()) ? await failure.textContent() : "No error shown";
			await expectElementToBeHidden(failure, {
				message: `The notebook should open without an error: ${reason}`,
			});
		}
		await expectElementToBeVisible(frame, {
			message: "The notebook should show its embedded interface",
			timeout: FRAME_APPEARS_TIMEOUT_MS,
		});
		await expectElementToBeVisible(
			frame.contentFrame().getByRole("button", { name: "Add code cell", exact: true }),
			{
				message: "The embedded notebook should show its code-cell control",
				timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
			},
		);
	}

	/** Waits for the kernel to finish connecting, which the run steps depend on. */
	async verifyKernelConnected(paneId: string): Promise<void> {
		await this.verifyFrameVisible(paneId);
		await expectElementToBeVisible(this.kernelStatus(paneId), {
			message: "The notebook should report its kernel state",
			timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
		});
		await expect
			.poll(async () => this.#kernelStatusLabel(paneId), {
				message: "The notebook's kernel should finish connecting",
				timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
			})
			.toBe(notebookData.frameUi.idleKernelStatus);
	}

	/** The frame's toolbar, a fresh untitled notebook's cells, and a kernel that started on its own. */
	async verifyNotebookShell(paneId: string): Promise<void> {
		await this.verifyFrameVisible(paneId);
		const ui = notebookData.frameUi;
		const frame = this.frameBody(paneId);
		for (const name of [ui.addCodeCell, ui.addMarkdownCell, ui.runAllCells]) {
			await expectElementToBeVisible(frame.getByRole("button", { name, exact: true }), {
				message: `The embedded notebook should offer "${name}"`,
				timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
			});
		}
		await expectElementToHaveCount(frame.getByRole("textbox"), 1, {
			message: "A new notebook should open with one empty cell",
		});
		await expectElementToBeVisible(
			frame.getByRole("button", { name: ui.interruptKernel, exact: true }),
			{
				message: "A trusted new notebook for this workspace should start its kernel on its own",
				timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
			},
		);
	}

	/** Adds a markdown cell, types into it, and switches it between rendered and source. */
	async verifyMarkdownCellRenders(paneId: string): Promise<void> {
		const ui = notebookData.frameUi;
		await click(
			this.frameBody(paneId).getByRole("button", { name: ui.addMarkdownCell, exact: true }),
		);
		const editor = this.editorFrame(paneId);
		const markdownCell = editor.getByRole("group", { name: "Cell 2" });
		await expectElementToBeVisible(markdownCell, {
			message: "Adding a markdown cell should add a second cell",
			timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
		});
		await fill(markdownCell.getByRole("textbox"), "# Notebook heading");
		await click(editor.getByRole("button", { name: "View rendered markdown", exact: true }));
		// A rendered heading's accessible name adds its permalink ("Notebook heading Link to …").
		await expectElementToBeVisible(
			markdownCell.getByRole("heading", { name: /^Notebook heading/, level: 1 }),
			{ message: "A markdown cell should render its heading once switched to rendered" },
		);
	}

	/**
	 * The notebook's editor: its frame carries the Files pane kilo.files opens in
	 * the workspace column, so the editor is the region named "Notebook editor".
	 */
	editorFrame(paneId: string) {
		return this.frameBody(paneId).getByRole("region", {
			name: notebookData.frameUi.editorRegion,
		});
	}

	/**
	 * The Notebooks page lists both switches with their copy, and each one toggles.
	 *
	 * These settings persist in the worker's app, so they are captured first and
	 * restored in `finally`: a failure part-way through must not leave a worker
	 * with a different trust or environment setting for every later notebook spec.
	 */
	async verifyNotebookSettings(): Promise<void> {
		const { autoCreateEnvironment, trustNewNotebooks } = notebookData.settings;
		const settings = [autoCreateEnvironment, trustNewNotebooks];
		await expectElementToBeVisible(this.settingsRoot(), {
			message: "The Notebooks settings page should open",
			timeout: accountData.settledTimeoutMs,
		});
		const original = new Map<string, string>();
		for (const setting of settings) {
			const toggle = this.settingsSwitch(setting.id);
			await expectElementToBeVisible(toggle, {
				message: `The page should offer "${setting.title}"`,
				timeout: accountData.settledTimeoutMs,
			});
			original.set(setting.id, (await getAttribute(toggle, "aria-checked")) ?? "");
		}
		try {
			for (const setting of settings) {
				const toggle = this.settingsSwitch(setting.id);
				await expectElementToBeVisible(toggle, `The page should offer "${setting.title}"`);
				await expectElementToHaveAttribute(toggle, "aria-label", setting.title, {
					message: `"${setting.title}" should be labelled for assistive tech`,
				});
				await expectElementToBeVisible(
					this.settingsRoot().getByText(setting.description, { exact: true }),
					`The page should describe "${setting.title}"`,
				);
				await this.#setSwitch(setting.id, !(original.get(setting.id) === "true"), setting.title);
				await this.#setSwitch(setting.id, original.get(setting.id) === "true", setting.title);
			}
		} finally {
			for (const setting of settings) {
				await this.#restoreSwitch(setting.id, original.get(setting.id), setting.title);
			}
		}
	}

	/** The model the stub answers, once the draft is pointed at it. */
	async selectStubModel(): Promise<void> {
		await this.#modelSelector.openModelSelector();
		await this.#modelSelector.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await this.#modelSelector.selectModel(CUSTOM_MODEL_OPTION_ID);
	}

	/**
	 * Starts a chat in `workspace`, sends `prompt` to the stub model, and opens
	 * the notebook the chat is working in beside it, so the agent runs with a
	 * notebook open.
	 *
	 * The draft is pointed at the stub explicitly: without a selection it falls
	 * back to the Kilo Gateway default, which the gateway stub forwards upstream.
	 * The first send opens the session asynchronously, so the pane is added only
	 * after the session exists — otherwise the "new" tab found next can be the
	 * Agent pane that opening created rather than the notebook.
	 */
	async openNotebookBesideChat(
		workspace: NotebookWorkspace,
		prompt: string,
		appShellPage: { openSettings(): Promise<void>; leaveSettings(): Promise<void> },
	): Promise<string> {
		await appShellPage.openSettings();
		await this.#chatSettings.configureStubProvider();
		await appShellPage.leaveSettings();
		await this.#composer.openDraftInWorkspace(workspace.path, workspace.name);
		await this.selectStubModel();
		await this.#composer.send(prompt);
		await waitForSessionStartedBySend();
		await this.#rememberSession();
		return this.addNotebookPane();
	}

	/** Opens a notebook in a session started in `workspace`. */
	async openNotebookInWorkspace(workspace: NotebookWorkspace): Promise<string> {
		await this.#files.startSessionInWorkspace(workspace.path, workspace.name);
		await this.#rememberSession();
		return this.addNotebookPane();
	}

	/**
	 * The decision is made before the frame connects, so the workspace column
	 * reporting the runtime as available is the point the filesystem is settled.
	 * For the cases that expect no file, waiting on the file itself would never
	 * finish, and waiting on the frame would also wait on the kernel.
	 */
	async verifyEnvironmentDecisionSettled(): Promise<void> {
		await expect
			.poll(async () => this.#notebookRoomReady(), {
				message: "The notebook's environment should be decided before its frame connects",
				timeout: NOTEBOOK_BOOT_TIMEOUT_MS,
			})
			.toBe(true);
	}

	/**
	 * Turns the environment setting on or off for the next notebook, leaving
	 * Settings as it found it. It persists in the worker app, so a caller that
	 * flips it must restore it afterwards.
	 */
	async setEnvironmentFileSetting(
		on: boolean,
		appShellPage: { openSettings(): Promise<void>; leaveSettings(): Promise<void> },
	): Promise<void> {
		const id = notebookData.settings.autoCreateEnvironment.id;
		await appShellPage.openSettings();
		await this.#settings.openSection(notebookData.settings.section);
		const toggle = this.settingsSwitch(id);
		const checked = (await getAttribute(toggle, "aria-checked")) === "true";
		if (checked !== on) await click(toggle);
		await expect
			.poll(() => getAttribute(toggle, "aria-checked"), {
				message: "The environment setting should be set",
			})
			.toBe(String(on));
		await appShellPage.leaveSettings();
	}

	/** The chat holding the prompt it was sent, found by the marker the prompt carried. */
	async verifyChatHoldsPrompt(marker: string): Promise<void> {
		await this.#composer.verifyChatStarted(marker);
	}

	async verifyNotebookNeedsSignIn(): Promise<void> {
		const entry = this.launcherEntry();
		await expectElementToBeVisible(entry, "The launcher should offer a Notebook pane");
		await expectElementToBeDisabled(
			entry,
			"A signed-out user should not be able to open a notebook",
		);
	}

	/** The frame is the notebook app, titled and allowed the capabilities it uses, not sandboxed. */
	async verifyFrameAttributes(paneId: string): Promise<void> {
		const frame = this.frame(paneId);
		await this.verifyFrameVisible(paneId);
		await expectElementToHaveAttribute(frame, "title", notebookData.frame.title, {
			message: "The notebook frame should be titled for assistive tech",
		});
		await expectElementToHaveAttribute(frame, "allow", notebookData.frame.allowPattern, {
			message: "The notebook frame should be allowed the clipboard it uses",
		});
		await expectElementToHaveAttribute(frame, "src", notebookData.frame.srcPattern, {
			message: "The notebook frame should load from the app's notebook origin",
		});
		expect(
			await getAttribute(frame, "sandbox"),
			"The notebook app frame should not be sandboxed",
		).toBeNull();
	}

	/** Two notebooks in one session keep separate panes and documents. */
	async openTwoNotebooks(): Promise<[string, string]> {
		await this.#newWorkSession.openAndStartEmptySession();
		await this.#rememberSession();
		const first = await this.addNotebookPane();
		const second = await this.addNotebookPane();
		return [first, second];
	}

	async verifyTwoNotebooksPreserved(first: string, second: string): Promise<void> {
		await expectElementToBeVisible(this.tab(first), "The first notebook tab should stay open");
		await expectElementToBeVisible(this.tab(second), "The second notebook tab should stay open");
		// Cold runtimes mount the frame only after their status and environment settle.
		await this.verifyFrameVisible(first);
		await this.verifyFrameVisible(second);
		const sourceOf = async (paneId: string, name: string): Promise<string> => {
			const src = await getAttribute(this.frame(paneId), "src");
			expect(src, `${name} should have a frame source`).not.toBeNull();
			return src as string;
		};
		const firstId = new URL(await sourceOf(first, "The first notebook")).searchParams.get(
			"notebook_id",
		);
		const secondId = new URL(await sourceOf(second, "The second notebook")).searchParams.get(
			"notebook_id",
		);
		expect(firstId, "The two notebooks should have distinct documents").not.toBe(secondId);
		await click(this.tab(first));
		await expectElementToBeVisible(this.frame(first), "Selecting a tab should show its notebook");
		await click(this.tab(second));
		await expectElementToBeVisible(this.frame(second), "Selecting a tab should show its notebook");
	}

	/** The carousel toggle changes the arrangement and keeps both panes. */
	async verifyCarouselToggle(first: string, second: string): Promise<void> {
		const toggle = this.arrangement();
		await expectElementToBeVisible(toggle, "The session should offer its arrangement toggle");
		await click(toggle);
		await expectElementToHaveAttribute(toggle, "aria-pressed", "true", {
			message: "The toggle should switch the session to the carousel arrangement",
		});
		await expectElementToBeVisible(this.tab(first), "The carousel should keep the first notebook");
		await expectElementToBeVisible(
			this.tab(second),
			"The carousel should keep the second notebook",
		);
		await click(toggle);
		await expectElementToHaveAttribute(toggle, "aria-pressed", "false", {
			message: "The toggle should switch back to the tiles arrangement",
		});
	}

	/** Leaving the session for the New Session page and back keeps its notebook panes. */
	async verifySessionSwitchRestoresPanes(title: string, paneIds: readonly string[]): Promise<void> {
		await renameWorkSession(await this.activeSessionId(), title);
		await this.openLauncher();
		await this.#sessionList.switchTo(title);
		await expectElementToBeVisible(this.workbench(), `The session ${title} should reopen`);
		for (const paneId of paneIds) {
			await expectElementToBeVisible(
				this.tab(paneId),
				"Reopening a session should restore its tabs",
			);
		}
		await click(this.tab(paneIds[0]!));
		await this.verifyFrameVisible(paneIds[0]!);
	}

	/** At the minimum window size and zoomed in, the tab and notebook stay visible. */
	async verifyChromeAtMinimumWindowSize(paneId: string): Promise<void> {
		const original = await this.electronApp.evaluate(({ BrowserWindow }) => {
			const window = BrowserWindow.getAllWindows()[0];
			if (!window) throw new Error("No app window to resize");
			const [width = 0, height = 0] = window.getSize();
			const [minWidth = 0, minHeight = 0] = window.getMinimumSize();
			const zoom = window.webContents.getZoomFactor();
			return { width, height, minWidth, minHeight, zoom };
		});
		try {
			await this.electronApp.evaluate(({ BrowserWindow }, size) => {
				BrowserWindow.getAllWindows()[0]?.setSize(size.minWidth, size.minHeight);
			}, original);
			// Without a minimum the window would shrink to nothing and this case would prove nothing.
			expect(
				original.minWidth > 0 && original.minHeight > 0,
				"The app window should set a minimum size",
			).toBe(true);
			await expect
				.poll(
					() =>
						this.electronApp.evaluate(({ BrowserWindow }) =>
							BrowserWindow.getAllWindows()[0]?.getSize(),
						),
					{ message: "The window should reach its minimum size" },
				)
				.toEqual([original.minWidth, original.minHeight]);
			const contentSize = await this.electronApp.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows()[0]!.getContentSize(),
			);
			// Chromium may floor or ceil a CSS-pixel size that does not divide evenly
			// by the zoom, so allow a pixel either way rather than matching a round.
			const waitForViewport = async (zoom: number): Promise<void> => {
				const difference = async (): Promise<number> => {
					const viewport = await getPage().evaluate(() => ({
						width: window.innerWidth,
						height: window.innerHeight,
					}));
					return Math.max(
						Math.abs(viewport.width - Math.round(contentSize[0]! / zoom)),
						Math.abs(viewport.height - Math.round(contentSize[1]! / zoom)),
					);
				};
				await expect
					.poll(difference, {
						message: `The renderer viewport should reflect the window at ${zoom}x zoom`,
					})
					.toBeLessThanOrEqual(1);
			};
			await waitForViewport(1);
			await expectElementToBeVisible(this.tab(paneId), "The notebook tab should stay visible");
			await expectElementToBeVisible(this.frame(paneId), "The notebook should stay visible");
			await expectElementToBeInViewport(
				this.tab(paneId),
				"The notebook tab should intersect the viewport at minimum size",
			);
			await expectElementToBeInViewport(
				this.frame(paneId),
				"The notebook should intersect the viewport at minimum size",
			);
			await this.electronApp.evaluate(({ BrowserWindow }) => {
				BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.5);
			});
			await waitForViewport(1.5);
			await expectElementToBeVisible(
				this.tab(paneId),
				"The notebook tab should stay visible when zoomed in",
			);
			await expectElementToBeVisible(
				this.frame(paneId),
				"The notebook should stay visible when zoomed in",
			);
			await expectElementToBeInViewport(
				this.tab(paneId),
				"The notebook tab should intersect the viewport when zoomed in",
			);
			await expectElementToBeInViewport(
				this.frame(paneId),
				"The notebook should intersect the viewport when zoomed in",
			);
		} finally {
			await this.electronApp.evaluate(({ BrowserWindow }, restore) => {
				const window = BrowserWindow.getAllWindows()[0];
				window?.webContents.setZoomFactor(restore.zoom);
				window?.setSize(restore.width, restore.height);
			}, original);
		}
	}

	/** Closes the sessions this test opened, so the shared worker app starts the next one clean. */
	async cleanup(): Promise<void> {
		try {
			await pressPageKeyboard("Escape");
		} catch {
			// No page or no menu: nothing to dismiss.
		}
		for (const id of this.#createdSessionIds.splice(0)) {
			try {
				await removeWorkSession(id);
			} catch {
				// The test may have removed the session already.
			}
		}
	}

	// --- Internals ---

	/** Clicks a switch only if it is not already in `checked`, and waits for it to land. */
	async #setSwitch(id: string, checked: boolean, title: string): Promise<void> {
		const toggle = this.settingsSwitch(id);
		if (((await getAttribute(toggle, "aria-checked")) === "true") !== checked) await click(toggle);
		await expect
			.poll(() => getAttribute(toggle, "aria-checked"), {
				message: `"${title}" should be ${checked ? "on" : "off"}`,
			})
			.toBe(String(checked));
	}

	/** Best-effort restore: the page may be gone, and a failure here must not mask the original one. */
	async #restoreSwitch(id: string, original: string | undefined, title: string): Promise<void> {
		await this.#setSwitch(id, original === "true", title).catch(() => undefined);
	}

	/** Adds a notebook to the open session from its header's + menu; returns the pane id. */
	private async addNotebookPane(): Promise<string> {
		const existing = await this.#paneTabIds();
		await click(this.addPane());
		await expectElementToBeVisible(this.launchPane(), "The + menu should offer Notebook");
		await click(this.launchPane());
		return this.#waitForNewPaneId(existing);
	}

	private async activeSessionId(): Promise<string> {
		const id = await getAttribute(this.workbench(), "data-session-id");
		if (!id) throw new Error("The open work session should carry its id");
		return id;
	}

	/** The kernel status the frame shows, as its status element names it. */
	async #kernelStatusLabel(paneId: string): Promise<string> {
		return (await getAttribute(this.kernelStatus(paneId), "aria-label")) ?? "";
	}

	async #rememberSession(): Promise<void> {
		const id = await this.activeSessionId();
		if (!this.#createdSessionIds.includes(id)) this.#createdSessionIds.push(id);
	}

	/** The notebook's frame is requesting the app's notebook origin, i.e. its room exists. */
	async #notebookRoomReady(): Promise<boolean> {
		return getPage().evaluate(
			(frameQaId) =>
				[...document.querySelectorAll(`iframe[data-qa-id="${frameQaId}"]`)].some((frame) =>
					(frame.getAttribute("src") ?? "").includes("notebook"),
				),
			notebookLocators.frame,
		);
	}

	async #paneTabIds(): Promise<string[]> {
		return getPage().evaluate(() => {
			return [...document.querySelectorAll('[data-qa-id^="chat-pane-tab-"]')]
				.map((element) => element.getAttribute("data-qa-id") ?? "")
				.filter(
					(qaId) => qaId.startsWith("chat-pane-tab-") && !qaId.startsWith("chat-pane-tab-status-"),
				)
				.map((qaId) => qaId.slice("chat-pane-tab-".length))
				.filter(Boolean);
		});
	}

	async #waitForNewPaneId(existing: readonly string[]): Promise<string> {
		const created = await getPage().waitForFunction(
			({ known }) =>
				[...document.querySelectorAll('[data-qa-id^="chat-pane-tab-"]')]
					.map((element) => element.getAttribute("data-qa-id") ?? "")
					.filter(
						(qaId) =>
							qaId.startsWith("chat-pane-tab-") && !qaId.startsWith("chat-pane-tab-status-"),
					)
					.map((qaId) => qaId.slice("chat-pane-tab-".length))
					.find((paneId) => paneId && !known.includes(paneId)) ?? false,
			{ known: existing },
		);
		const paneId = (await created.jsonValue()) as string;
		await expectElementToBeVisible(this.tab(paneId), "A Notebook tab should appear");
		return paneId;
	}
}
