import { expect, type Locator } from "@playwright/test";

import {
	click,
	expectElementToContainText,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToHaveAttribute,
	expectElementToHaveCount,
	expectElementToHaveText,
	fill,
	focus,
	getAttribute,
	getLocator,
	getLocatorByTestId,
	getLocatorByText,
	getLocatorCount,
	hover,
	pressPageKeyboard,
	reloadPage,
} from "@anaconda/playwright-utils";

import { SESSION_TITLED_TIMEOUT_MS } from "../chat/chat-composer-page.js";
import { sessionListData } from "../../testdata/work-sessions/session-list.js";
import { callDomainObject } from "../../utils/kernel-bridge.js";
import {
	createAndActivateWorkspace,
	NewWorkSessionPage,
	WORK_SESSIONS_CALLER,
} from "./new-work-session-page.js";

const SESSION_LIST = sessionListData.locators;

/** Page object for kilo.work-sessions' session list (the sidebar). */
export class SessionListPage {
	readonly #newWorkSession = new NewWorkSessionPage();

	// --- Locators ---

	private readonly list = () => getLocatorByTestId(SESSION_LIST.listTestId);
	private readonly row = (title: string): Locator =>
		this.list().getByTestId(SESSION_LIST.itemTestIdPattern).filter({ hasText: title });
	/**
	 * The row only while it is active. `row` matches the archived variant too,
	 * so it stays "visible" once the Archived shelf is expanded — which makes
	 * any "it left the list" assertion depend on the shelf's state.
	 */
	private readonly activeRow = (title: string): Locator =>
		this.activeRows().filter({ hasText: title });
	private readonly openRow = (): Locator =>
		this.activeRows().filter({ has: getLocator('[aria-current="page"]') });

	private readonly renameInput = () => getLocatorByTestId(SESSION_LIST.itemRenameTestId);
	private readonly activeRows = () => this.list().getByTestId(SESSION_LIST.itemTestId);
	private readonly rowTitles = () => this.list().getByTestId(SESSION_LIST.itemTitleTestId);
	private readonly exactRowTitle = (title: string): Locator =>
		this.rowTitles().getByText(title, { exact: true });
	private readonly archivedRow = (title: string): Locator =>
		this.list().getByTestId(SESSION_LIST.archivedItemTestId).filter({ hasText: title });
	private readonly rowTrigger = (title: string): Locator =>
		this.row(title).getByTestId(SESSION_LIST.itemTriggerTestId);
	private readonly rowMore = (title: string): Locator =>
		this.row(title).getByTestId(SESSION_LIST.itemMoreTestId);
	private readonly inbox = () => this.list().getByTestId(SESSION_LIST.inboxTestId);
	private readonly virtualList = () => this.list().getByTestId(SESSION_LIST.virtualListTestId);
	private readonly pinnedShelf = () => this.list().getByTestId(SESSION_LIST.pinnedToggleTestId);
	private readonly archivedShelf = () => this.list().getByTestId(SESSION_LIST.archivedToggleTestId);
	private readonly menuPin = () => getLocatorByTestId(SESSION_LIST.menuPinTestId);
	private readonly menuRename = () => getLocatorByTestId(SESSION_LIST.menuRenameTestId);
	private readonly menuArchive = () => getLocatorByTestId(SESSION_LIST.menuArchiveTestId);
	private readonly menuDelete = () => getLocatorByTestId(SESSION_LIST.menuDeleteTestId);
	private readonly deleteConfirm = () => getLocatorByTestId(SESSION_LIST.deleteConfirmTestId);
	private readonly deleteCancel = () => getLocatorByTestId(SESSION_LIST.deleteCancelTestId);
	private readonly deleteDialog = () => getLocatorByTestId(SESSION_LIST.deleteDialogTestId);
	private readonly deleteChatPreview = () =>
		getLocatorByTestId(SESSION_LIST.deleteChatPreviewTestId);
	private readonly bulkRestore = () => getLocatorByTestId(SESSION_LIST.bulkRestoreTestId);
	private readonly bulkArchive = () => getLocatorByTestId(SESSION_LIST.bulkArchiveTestId);
	private readonly breadcrumb = () => getLocatorByTestId(SESSION_LIST.breadcrumbTestId);
	private readonly bulkDelete = () => getLocatorByTestId(SESSION_LIST.bulkDeleteTestId);
	private readonly bulkDeleteDialog = () => getLocatorByTestId(SESSION_LIST.bulkDeleteDialogTestId);
	private readonly bulkDeleteCancel = () => getLocatorByTestId(SESSION_LIST.bulkDeleteCancelTestId);
	private readonly menuRestore = () => getLocatorByTestId(SESSION_LIST.menuRestoreTestId);
	private readonly selectionHint = () => getLocatorByTestId(SESSION_LIST.selectionHintTestId);
	private readonly emptyArea = () => this.inbox().getByTestId(SESSION_LIST.emptyAreaTestId);
	private readonly rowInfo = (title: string): Locator =>
		this.row(title).getByTestId(SESSION_LIST.itemInfoTestId);
	private readonly shelfToggles = () =>
		this.list().getByTestId(SESSION_LIST.shelfToggleTestIdPattern);
	private readonly approvalGlyph = (title: string): Locator =>
		this.row(title).getByRole("status", { name: sessionListData.approvalStatusLabel, exact: true });
	private readonly archivedRows = () => this.list().getByTestId(SESSION_LIST.archivedItemTestId);
	private readonly rowsStartingWith = (prefix: string): Locator =>
		this.rowTitles().getByText(new RegExp(`^${prefix}`));
	private readonly newSessionPage = () => getLocatorByTestId(SESSION_LIST.newSessionPageTestId);
	private readonly workingGlyph = (title: string): Locator =>
		this.row(title).getByRole("status", { name: sessionListData.workingStatusLabel, exact: true });

	// --- Steps and assertions ---

	/** Opens the New Session page and starts an empty session from it. */
	async startSessionFromNewSessionPage(): Promise<void> {
		await this.#newWorkSession.openAndStartEmptySession();
	}

	/**
	 * Seeds sessions straight through the domain object. Starting them from the
	 * New Session page costs a second each, which a virtualized list needs far
	 * too many of to be worth doing through the UI.
	 */
	async seedSessions(titles: readonly string[]): Promise<string[]> {
		const ids: string[] = [];
		for (const title of titles) {
			const created = (await callDomainObject({
				domainId: "kilo.work-sessions/work-sessions",
				method: "create",
				input: { title },
				caller: WORK_SESSIONS_CALLER,
			})) as { id: string };
			ids.push(created.id);
		}
		return ids;
	}

	/** Archives seeded sessions straight through the domain object (test setup). */
	async archiveSessions(ids: readonly string[]): Promise<void> {
		for (const id of ids) {
			await callDomainObject({
				domainId: "kilo.work-sessions/work-sessions",
				method: "setArchived",
				input: { id, archived: true },
				caller: WORK_SESSIONS_CALLER,
			});
		}
	}

	/** Registers a workspace and makes it the active one (test setup). */
	async createWorkspaceAt(folderPath: string, name: string): Promise<string> {
		return createAndActivateWorkspace(folderPath, name);
	}

	/**
	 * Deletes seeded sessions straight through the domain object (test
	 * teardown). The app is worker-scoped, so what a test seeds is still there
	 * for the next one. By id rather than by row: it costs one call instead of
	 * a row menu and a confirmation each, and it works for a session a failed
	 * test never got on screen.
	 */
	async removeSessions(ids: readonly string[]): Promise<void> {
		for (const id of ids) {
			try {
				await callDomainObject({
					domainId: "kilo.work-sessions/work-sessions",
					method: "remove",
					input: { id },
					caller: WORK_SESSIONS_CALLER,
				});
			} catch (error) {
				// A test that deletes through the UI has already removed it.
				if (!String(error).includes("NOT_FOUND")) throw error;
			}
		}
	}

	/**
	 * Names the open session (test setup) and returns its id. A chat whose
	 * reply never finishes never gets a title from Kilo, so the row would
	 * otherwise keep a timestamped default no test can predict.
	 */
	async nameOpenSession(title: string): Promise<string> {
		const id = await getAttribute(this.openRow(), "data-session-id");
		if (!id) throw new Error("No session is open.");
		await callDomainObject({
			domainId: "kilo.work-sessions/work-sessions",
			method: "rename",
			input: { id, title },
			caller: WORK_SESSIONS_CALLER,
		});
		await this.verifyListed(title);
		return id;
	}

	/**
	 * Unregisters a workspace (test teardown). The app is worker-scoped, so a
	 * workspace a test leaves behind is still there for the next one — and a
	 * second one of the same name makes a result locator ambiguous.
	 */
	async removeWorkspace(workspaceId: string): Promise<void> {
		await callDomainObject({
			domainId: "kilo.work-sessions/workspaces",
			method: "setActive",
			input: { id: null },
			caller: WORK_SESSIONS_CALLER,
		});
		await callDomainObject({
			domainId: "kilo.work-sessions/workspaces",
			method: "remove",
			input: { id: workspaceId },
			caller: WORK_SESSIONS_CALLER,
		});
	}

	/** Asks main to re-check which workspace folders it can still reach. */
	async recheckWorkspaceFolders(): Promise<void> {
		await callDomainObject({
			domainId: "kilo.work-sessions/workspaces",
			method: "checkFolders",
			caller: WORK_SESSIONS_CALLER,
		});
	}

	/** Seeds one session inside a workspace, so the filter has both kinds to sort. */
	async seedSessionInWorkspace(title: string, workspaceId: string): Promise<string> {
		const created = (await callDomainObject({
			domainId: "kilo.work-sessions/work-sessions",
			method: "create",
			input: { title, workspaceId },
			caller: WORK_SESSIONS_CALLER,
		})) as { id: string };
		return created.id;
	}

	/** Starts an inline rename from the row menu, leaving the field open. */
	async startRename(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuRename());
		await expectElementToBeVisible(this.renameInput(), "The rename field should open");
	}

	async typeRenameTitle(next: string): Promise<void> {
		await fill(this.renameInput(), next);
	}

	async cancelRename(): Promise<void> {
		await pressPageKeyboard("Escape");
	}

	async commitRename(): Promise<void> {
		await pressPageKeyboard("Enter");
	}

	async verifyRenameClosed(): Promise<void> {
		await expectElementToBeHidden(this.renameInput(), {
			message: "The rename field should close",
		});
	}

	/** Adds a row to the selection without opening it. */
	async selectWithMetaClick(title: string): Promise<void> {
		await click(this.rowTrigger(title), {
			modifiers: ["Meta"],
		});
	}

	/** The selection's own menu, which the rows open on right-click. */
	async openSelectionMenu(title: string): Promise<void> {
		await click(this.row(title), { button: "right" });
	}

	async verifySelectionCount(count: number): Promise<void> {
		await expectElementToBeVisible(getLocatorByText(`${count} sessions selected`), {
			message: `The selection menu should name ${count} sessions`,
		});
	}

	async restoreSelection(): Promise<void> {
		await click(this.bulkRestore());
	}

	async verifyBulkArchiveAbsent(): Promise<void> {
		await expectElementToBeHidden(this.bulkArchive(), {
			message: "An already-archived selection should not offer Archive",
		});
	}

	/** How many rows the virtualized list is holding in the DOM right now. */
	async mountedRowCount(): Promise<number> {
		return getLocatorCount(this.activeRows());
	}

	async verifyFewerRowsMountedThan(total: number): Promise<void> {
		const mounted = await this.mountedRowCount();
		expect(mounted, "The list should mount some rows").toBeGreaterThan(0);
		expect(mounted, `The list should mount fewer than all ${total} sessions`).toBeLessThan(total);
	}

	/** The open session's sidebar tab: selected (aria-current, data-active) and named `title`. */
	async verifyActiveTab(title: string): Promise<void> {
		const row = this.openRow().filter({ hasText: title });
		await expectElementToBeVisible(row, {
			message: `The active session tab should be "${title}"`,
			timeout: SESSION_TITLED_TIMEOUT_MS,
		});
		await expectElementToHaveAttribute(row, "data-active", "true", {
			message: `The "${title}" row should carry the selected state`,
		});
		await expectElementToHaveText(row.getByTestId(SESSION_LIST.itemTitleTestId), title, {
			message: `The active tab should be named "${title}"`,
		});
	}

	/** Listed and not archived — restoring puts a session back here. */
	async verifyActiveListed(title: string): Promise<void> {
		await expectElementToBeVisible(
			this.activeRow(title),
			`${title} should be back in the active list`,
		);
	}

	async verifyNotListed(title: string): Promise<void> {
		await expectElementToBeHidden(this.row(title), {
			message: `${title} should not be mounted yet`,
		});
	}

	async focusRow(title: string): Promise<void> {
		await focus(this.rowTrigger(title));
	}

	async pressArrowDown(times: number): Promise<void> {
		for (let step = 0; step < times; step += 1) {
			await pressPageKeyboard("ArrowDown");
		}
	}

	// The library has no focus assertion, so this uses Playwright's, as the
	// chat find page object does.
	async verifyRowFocused(title: string): Promise<void> {
		await expect(this.rowTrigger(title), `${title} should hold the focus`).toBeFocused();
	}

	/**
	 * The row list carries every session's height, not just the mounted rows',
	 * so the scrollbar represents the whole history. Geometry and scrolling by
	 * pixel have no wrapper in the library.
	 */
	async verifyRowListTallerThanViewport(): Promise<void> {
		const rows = await this.virtualList().boundingBox();
		const inbox = await this.inbox().boundingBox();
		expect(
			rows?.height ?? 0,
			"The row list should span more than the visible inbox",
		).toBeGreaterThan(inbox?.height ?? 0);
	}

	async scrollToBottom(): Promise<void> {
		await this.inbox().evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
	}

	/**
	 * The listed titles, in the order the list shows them. An array of exact
	 * titles also pins how many rows are listed.
	 */
	async verifyRowOrder(titles: readonly string[]): Promise<void> {
		await expectElementToHaveText(this.rowTitles(), [...titles], {
			message: `The list should show ${titles.join(", ")} in that order`,
		});
	}

	/** Asks to delete a session, leaving the confirmation open. */
	async openDeleteDialog(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuDelete());
		await expectElementToBeVisible(this.deleteDialog(), "Deleting a session should ask first");
	}

	/** The confirmation names the session it would delete, so a stray click is visible. */
	async verifyDeleteDialogNames(title: string): Promise<void> {
		await expectElementToBeVisible(
			this.deleteChatPreview().getByText(title, { exact: true }),
			`The delete confirmation should name ${title}`,
		);
	}

	async cancelDelete(): Promise<void> {
		await click(this.deleteCancel());
		await expectElementToBeHidden(this.deleteDialog(), {
			message: "Cancel should close the delete confirmation",
		});
	}

	async verifyListed(title: string): Promise<void> {
		await expectElementToBeVisible(this.row(title), `${title} should be listed`);
	}

	async verifyOpen(title: string | RegExp): Promise<void> {
		await expectElementToBeVisible(
			this.breadcrumb().getByText(title, { exact: true }),
			`The header should name ${title}`,
		);
	}

	/** Opens another session from its row in the list. */
	async switchTo(title: string): Promise<void> {
		await click(this.rowTrigger(title));
		await this.verifyOpen(title);
	}

	/** Reloads the window: the list comes back from kilo.work-sessions' store in main. */
	async reloadWindow(): Promise<void> {
		await reloadPage();
		await expectElementToBeVisible(this.list(), "The session list should show after a reload");
	}

	async rename(from: string, to: string): Promise<void> {
		await this.openRowMenu(from);
		await click(this.menuRename());
		await fill(this.renameInput(), to);
		await pressPageKeyboard("Enter");
		await this.verifyListed(to);
	}

	async pin(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuPin());
		await expectElementToBeVisible(this.pinnedShelf(), "A pinned session should sit under Pinned");
	}

	/** The same menu entry unpins; it reads "Unpin" once the session is pinned. */
	async unpin(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuPin());
		await expectElementToBeHidden(this.pinnedShelf(), {
			message: "Unpinning the only pinned session should drop the Pinned shelf",
		});
	}

	/**
	 * Shift+Click selects the row for a bulk action rather than opening it —
	 * the same modifier the list uses to extend a selection with the keyboard.
	 */
	async selectWithShiftClick(title: string): Promise<void> {
		await click(this.rowTrigger(title), {
			modifiers: ["Shift"],
		});
	}

	async verifySelected(title: string): Promise<void> {
		await expectElementToHaveAttribute(this.row(title), "data-selected", "true", {
			message: `${title} should be selected`,
		});
	}

	/**
	 * Opens the row menu to inspect it. The row's timestamp slot only fades on
	 * hover rather than leaving the layer, so it can sit over the "…" trigger
	 * and swallow the click; the trigger itself is visible and stable, so the
	 * hit-target check is the only thing in the way.
	 *
	 * A menu closed a moment ago stays mounted while it animates out. Opening
	 * over it finds the old menu's items, which then vanish under the click, so
	 * its Delete item (every row menu has one) must be gone first.
	 */
	async openRowMenu(title: string): Promise<void> {
		await expectElementToHaveCount(this.menuDelete(), 0, {
			message: "A row menu closed earlier should be gone before another opens",
		});
		await hover(this.row(title));
		await click(this.rowMore(title), { force: true });
	}

	async verifyRowMenuOffersSessionActions(): Promise<void> {
		await expectElementToBeVisible(this.menuPin(), "The row menu should offer Pin");
		await expectElementToBeVisible(this.menuRename(), "The row menu should offer Rename");
		await expectElementToBeVisible(this.menuDelete(), "The row menu should offer Delete");
	}

	async verifyRowMenuClosed(): Promise<void> {
		await expectElementToBeHidden(this.menuRename(), {
			message: "The row menu should be closed",
		});
	}

	/**
	 * Neither the row menu nor the selection's menu is open. Hidden checks pass
	 * at once, so callers first wait on something the gesture settles.
	 */
	async verifyNoListMenuOpen(): Promise<void> {
		await this.verifyRowMenuClosed();
		await expectElementToBeHidden(this.bulkArchive(), {
			message: "The selection menu's Archive should not be showing",
		});
		await expectElementToBeHidden(this.bulkDelete(), {
			message: "The selection menu's Delete should not be showing",
		});
	}

	/**
	 * Deletes the session wherever it sits, for teardown that runs after either
	 * outcome. Decides on the active row, which callers have settled, and not on
	 * the Archived shelf: while nothing is archived there is no shelf, and
	 * `isElementVisible` waits out its whole timeout before saying so.
	 */
	async deleteAnywhere(title: string): Promise<void> {
		if (await this.activeRow(title).isVisible()) await this.deleteFromRowMenu(title);
		else await this.delete(title);
	}

	/** The row as it renders on the Archived shelf, which must be expanded first. */
	async verifyArchivedListed(title: string): Promise<void> {
		await expectElementToBeVisible(
			this.archivedRow(title),
			`${title} should be listed on the Archived shelf`,
		);
	}

	async archive(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuArchive());
		await expectElementToBeHidden(this.activeRow(title), {
			message: "An archived session should leave the active list",
		});
	}

	/** How many listed rows carry exactly this title, for titles two sessions share. */
	async verifyRowsTitled(title: string, count: number): Promise<void> {
		await expectElementToHaveCount(this.exactRowTitle(title), count, {
			message: `${count} rows should be titled "${title}"`,
		});
	}

	/** With no session left to show, the main area goes back to the New Session page. */
	async verifyNewSessionPageShown(): Promise<void> {
		await expectElementToBeVisible(
			this.newSessionPage(),
			"The New Session page should show once no session is open",
		);
	}

	/** The selection menu's Archive entry, which names how many it would archive. */
	async verifyBulkArchiveOffers(label: string): Promise<void> {
		await expectElementToContainText(this.bulkArchive(), label, {
			message: `The selection menu should offer to archive ${label}`,
		});
	}

	async verifyBulkRestoreOffers(label: string): Promise<void> {
		await expectElementToContainText(this.bulkRestore(), label, {
			message: `The selection menu should offer to restore ${label}`,
		});
	}

	/** The single row menu offers Archive for any session that is not archived yet. */
	async verifyRowMenuOffersArchive(): Promise<void> {
		await expectElementToBeVisible(this.menuArchive(), "The row menu should offer Archive");
	}

	/** The row shows the Working glyph while its chat has a turn in flight. */
	async verifyWorking(title: string): Promise<void> {
		await expectElementToBeVisible(this.workingGlyph(title), `${title} should show as working`);
	}

	/** The row's info line names its workspace, when the view shows it. */
	async verifyRowLocation(title: string, location: string): Promise<void> {
		await expectElementToHaveText(this.rowInfo(title), location, {
			message: `${title} should be labelled with ${location}`,
		});
	}

	async verifyNoRowLocation(title: string): Promise<void> {
		await expectElementToBeHidden(this.rowInfo(title), {
			message: `${title} should carry no workspace label`,
		});
	}

	/** The row shows the approval glyph while its chat waits on the user. */
	async verifyRequiresApproval(title: string): Promise<void> {
		await expectElementToBeVisible(
			this.approvalGlyph(title),
			`${title} should show that it requires approval`,
		);
	}

	/** The shelf headers' labels, top to bottom: which section a reader meets first. */
	async verifyShelfOrder(labels: readonly string[]): Promise<void> {
		await expectElementToHaveText(this.shelfToggles(), [...labels], {
			message: `The list should show the ${labels.join(", ")} shelves in that order`,
		});
	}

	/** How many listed rows have a title starting with `prefix`, such as timestamped defaults. */
	async verifyRowsStartingWith(prefix: string, count: number): Promise<void> {
		await expectElementToHaveCount(this.rowsStartingWith(prefix), count, {
			message: `${count} rows should be titled "${prefix}…"`,
		});
	}

	/** How many archived rows the shelf has mounted, for its virtualization. */
	async archivedRowCount(): Promise<number> {
		return getLocatorCount(this.archivedRows());
	}

	async verifyFewerArchivedRowsMountedThan(total: number): Promise<void> {
		const mounted = await this.archivedRowCount();
		expect(mounted, "The Archived shelf should mount some rows").toBeGreaterThan(0);
		expect(
			mounted,
			`The shelf should mount fewer than all ${total} archived sessions`,
		).toBeLessThan(total);
	}

	/**
	 * Clicks the row menu's Pin (or Unpin) without waiting on the shelf, so a
	 * test can fire toggles back to back the way a fast double click does.
	 */
	async togglePinWithoutWaiting(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuPin());
	}

	/** Clicks Archive without waiting for the row to move, for back-to-back toggles. */
	async archiveWithoutWaiting(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuArchive());
	}

	/** Clicks Restore without waiting for the row to move, for back-to-back toggles. */
	async restoreWithoutWaiting(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuRestore());
	}

	/** Asks to delete the whole selection from its menu, leaving the dialog open. */
	async openBulkDelete(): Promise<void> {
		await click(this.bulkDelete());
		await expectElementToBeVisible(
			this.bulkDeleteDialog(),
			"Deleting a selection should ask first",
		);
	}

	/** Cancel on the selection's delete dialog: the sessions all stay. */
	async cancelBulkDelete(): Promise<void> {
		await click(this.bulkDeleteCancel());
		await expectElementToBeHidden(this.bulkDeleteDialog(), {
			message: "Cancel should close the selection's delete dialog",
		});
	}

	/**
	 * An archived row's menu: Restore in place of Archive, and no Pin, because
	 * an archived session cannot be pinned (`sessionRowCapabilities`).
	 */
	async verifyArchivedRowMenuOffersRestoreOnly(): Promise<void> {
		await expectElementToBeVisible(
			this.menuRestore(),
			"An archived session's menu should offer Restore",
		);
		await expectElementToBeHidden(this.menuArchive(), {
			message: "An archived session's menu should not offer Archive",
		});
		await expectElementToBeHidden(this.menuPin(), {
			message: "An archived session's menu should not offer Pin",
		});
	}

	/** Right-clicks the empty area below the rows, where no session sits. */
	async rightClickBelowRows(): Promise<void> {
		await click(this.emptyArea(), { button: "right" });
	}

	/**
	 * The list is back at the top. Scroll position has no assertion in the
	 * library, so this polls Playwright's, as the geometry assertion above
	 * uses it: the reset runs in an effect after the new list renders.
	 */
	async verifyListScrolledToTop(): Promise<void> {
		await expect
			.poll(async () => this.inbox().evaluate((element) => element.scrollTop), {
				message: "Changing the view should scroll the list back to the top",
			})
			.toBe(0);
	}

	/** The hint reads "<n> selected · Esc to clear" while a selection stands. */
	async verifySelectionHintCount(count: number): Promise<void> {
		await expectElementToHaveText(this.selectionHint(), new RegExp(`^${count} selected\\b`), {
			message: `The selection hint should still name ${count} selected sessions`,
		});
	}

	/** Deletes an archived session, expanding the Archived shelf first when it is collapsed. */
	async delete(title: string): Promise<void> {
		const archivedToggle = this.archivedShelf();
		if ((await getAttribute(archivedToggle, "aria-expanded")) !== "true") {
			await click(archivedToggle);
		}
		await this.deleteFromRowMenu(title);
	}

	private async deleteFromRowMenu(title: string): Promise<void> {
		await this.openRowMenu(title);
		await click(this.menuDelete());
		await click(this.deleteConfirm());
		await expectElementToBeHidden(this.row(title), {
			message: `${title} should leave the list once deleted`,
		});
	}
}
