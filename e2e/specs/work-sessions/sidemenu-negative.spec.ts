import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { test } from "../../fixtures/work-sessions/sidemenu-negative.js";
import { removePathAfterAppStops } from "../../fixtures/shell.js";
import { sessionListData } from "../../testdata/work-sessions/session-list.js";
import { sessionNegativeData } from "../../testdata/work-sessions/session-negative.js";

const DATA = sessionNegativeData;

/**
 * The side menu when things go the way nobody planned: two sessions sharing a
 * title, the last one deleted, a selection mixing archived and active rows, a
 * workspace removed under the filter, and a search that finds
 * nothing.
 *
 * Every test seeds its own uniquely named sessions and removes them by id, so
 * it leaves the shared app as it found it whichever step fails.
 */
test.describe("Side menu negative scenarios @packaged", () => {
	let seeded: string[] = [];

	test.afterEach(async ({ sessionListPage }) => {
		await sessionListPage.removeSessions(seeded.splice(0));
	});

	// Nothing forbids two sessions sharing a title, so the list has to show
	// both rather than merge or hide one.
	test("Verify both sessions are listed when a rename repeats another session's title", async ({
		sessionListPage,
	}) => {
		seeded = await sessionListPage.seedSessions([DATA.duplicate.kept, DATA.duplicate.renamed]);
		await sessionListPage.reloadWindow();

		await sessionListPage.startRename(DATA.duplicate.renamed);
		await sessionListPage.typeRenameTitle(DATA.duplicate.kept);
		await sessionListPage.commitRename();
		await sessionListPage.verifyRenameClosed();

		await sessionListPage.verifyRowsTitled(DATA.duplicate.kept, 2);
		await sessionListPage.verifyRowsTitled(DATA.duplicate.renamed, 0);
	});

	// Every other delete spec leaves a survivor; with none, the list empties
	// and the main area goes back to starting a session.
	test("Verify the list empties and the New Session page shows once the last session is deleted", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		seeded = await sessionListPage.seedSessions([DATA.lastSession]);
		await sessionListPage.reloadWindow();
		await sessionListPage.switchTo(DATA.lastSession);

		await sessionListPage.deleteAnywhere(DATA.lastSession);

		await sidemenuPage.verifyNoSessionsYet();
		await sessionListPage.verifyNewSessionPageShown();
	});

	// The selection menu splits a mixed selection: Archive acts on the active
	// row only and Restore on the archived one, so neither counts both.
	test("Verify a mixed selection offers to archive the active rows and restore the archived ones", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		seeded = await sessionListPage.seedSessions([DATA.mixed.archived, DATA.mixed.active]);
		await sessionListPage.reloadWindow();
		await sessionListPage.archive(DATA.mixed.archived);
		await sidemenuPage.expandArchivedShelf();

		await sessionListPage.selectWithMetaClick(DATA.mixed.active);
		await sessionListPage.selectWithMetaClick(DATA.mixed.archived);
		await sessionListPage.openSelectionMenu(DATA.mixed.active);
		await sessionListPage.verifySelectionCount(2);

		await sessionListPage.verifyBulkArchiveOffers("Archive 1 session");
		await sessionListPage.verifyBulkRestoreOffers("Restore 1 session");
		await sidemenuPage.closeWithEscape();
	});

	// The filter's focus names a workspace id; once that workspace is gone the
	// list falls back to All instead of filtering on nothing forever.
	test("Verify the filter falls back to All workspaces when the focused workspace is removed", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		const rawPath = await mkdtemp(path.join(os.tmpdir(), "kilo-negative-"));
		const folder = await realpath(rawPath);
		removePathAfterAppStops(rawPath);
		removePathAfterAppStops(folder);
		const name = path.basename(folder);
		const workspaceId = await sessionListPage.createWorkspaceAt(folder, name);
		seeded = [
			await sessionListPage.seedSessionInWorkspace(DATA.removedWorkspace.inside, workspaceId),
			...(await sessionListPage.seedSessions([DATA.removedWorkspace.loose])),
		];
		await sessionListPage.reloadWindow();
		await sidemenuPage.focusWorkspaceInFilter(name);
		await sessionListPage.verifyNotListed(DATA.removedWorkspace.loose);

		await sessionListPage.removeWorkspace(workspaceId);

		await sidemenuPage.verifyFilterShowsAllWorkspaces();
		await sessionListPage.verifyListed(DATA.removedWorkspace.loose);
	});

	// The empty-query message per scope is covered; a query that matches no
	// workspace takes the dialog's other branch.
	test("Verify the search says No results. for a query no workspace matches", async ({
		sidemenuPage,
	}) => {
		await sidemenuPage.openSearch();
		await sidemenuPage.selectSearchScopeWorkspaces();
		await sidemenuPage.typeSearchQuery(DATA.searchNoMatch);

		await sidemenuPage.verifySearchMessage(sessionListData.searchNoResultsMessage);
		await sidemenuPage.closeWithEscape();
	});
});
