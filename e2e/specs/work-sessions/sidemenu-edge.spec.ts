import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { test } from "../../fixtures/work-sessions/sidemenu-edge.js";
import { removePathAfterAppStops } from "../../fixtures/shell.js";
import type { SessionListPage } from "../../pages/work-sessions/session-list-page.js";
import { sessionEdgeData } from "../../testdata/work-sessions/session-edge.js";

const DATA = sessionEdgeData;

/** A real, empty folder for a workspace, removed once the app stops. */
async function workspaceFolder(): Promise<string> {
	const rawPath = await mkdtemp(path.join(os.tmpdir(), "kilo-edge-"));
	const folder = await realpath(rawPath);
	removePathAfterAppStops(rawPath);
	removePathAfterAppStops(folder);
	return folder;
}

/** Pin then unpin `rounds` times, never waiting for a shelf in between. */
async function toggleRapidly(
	sessionListPage: SessionListPage,
	title: string,
	rounds: number,
): Promise<void> {
	for (let round = 0; round < rounds * 2; round += 1) {
		await sessionListPage.togglePinWithoutWaiting(title);
	}
}

/**
 * The side menu at its edges: awkward search queries, long and numerous
 * workspaces, a workspace that went away, same-titled sessions, a long
 * archive and toggles fired faster than they land.
 *
 * Every test seeds its own uniquely named sessions and workspaces and removes
 * them by id. Tests that change the list's view flag it, so `afterEach`
 * restores the filter and the row labels before deleting what they point at,
 * leaving the shared app as it found it whichever step fails.
 */
test.describe("Side menu edge cases @packaged", () => {
	let seededSessions: string[] = [];
	const seededWorkspaces: string[] = [];
	let restoreAllWorkspacesFilter = false;
	let restoreWorkspaceShownOnRows = false;

	test.afterEach(async ({ sidemenuPage, sessionListPage }) => {
		// Before the workspaces go: the filter may still point at one of them.
		if (restoreAllWorkspacesFilter) {
			restoreAllWorkspacesFilter = false;
			await sidemenuPage.focusAllWorkspacesInFilter();
		}
		if (restoreWorkspaceShownOnRows) {
			restoreWorkspaceShownOnRows = false;
			await sidemenuPage.setWorkspaceShownOnRows(false);
		}
		await sessionListPage.removeSessions(seededSessions.splice(0));
		for (const id of seededWorkspaces.splice(0)) await sessionListPage.removeWorkspace(id);
	});

	// The search lowercases and substring-matches; it must never treat the
	// query as a pattern, or `.*` would match every session.
	test("Verify the search matches regex characters and emoji literally", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		const { regexTitle, emojiTitle, plainTitle, regexQuery, emojiQuery } = DATA.literalSearch;
		seededSessions = await sessionListPage.seedSessions([regexTitle, emojiTitle, plainTitle]);
		await sessionListPage.reloadWindow();

		await sidemenuPage.openSearch();
		await sidemenuPage.typeSearchQuery(regexQuery);
		await sidemenuPage.verifySearchListsSession(regexTitle);
		await sidemenuPage.verifySearchDoesNotListSession(plainTitle);
		await sidemenuPage.verifySearchDoesNotListSession(emojiTitle);

		await sidemenuPage.typeSearchQuery(emojiQuery);
		await sidemenuPage.verifySearchListsSession(emojiTitle);
		await sidemenuPage.verifySearchDoesNotListSession(regexTitle);
		await sidemenuPage.closeWithEscape();
	});

	// The trigger label truncates; a name longer than the sidebar must not
	// widen the trigger past it.
	test("Verify a very long workspace name stays inside the filter trigger", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		seededWorkspaces.push(
			await sessionListPage.createWorkspaceAt(await workspaceFolder(), DATA.longWorkspaceName),
		);
		await sessionListPage.reloadWindow();

		restoreAllWorkspacesFilter = true;
		await sidemenuPage.focusWorkspaceInFilter(DATA.longWorkspaceName);
		await sidemenuPage.verifyFilterTriggerFitsSidebar();
		await sidemenuPage.verifyFilterLabelIsTruncated(DATA.longWorkspaceName);
	});

	// With far more workspaces than fit, the picker's own search still finds
	// one by name and narrows the list to it.
	test("Verify the workspace picker searches fifty workspaces", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		const { count, prefix, target } = DATA.manyWorkspaces;
		for (let index = 0; index < count; index += 1) {
			seededWorkspaces.push(
				await sessionListPage.createWorkspaceAt(await workspaceFolder(), `${prefix} ${index}`),
			);
		}
		await sessionListPage.reloadWindow();

		await sidemenuPage.searchWorkspacePicker(target);
		await sidemenuPage.verifyWorkspacePickerOffers(target);
		await sidemenuPage.verifyWorkspacePickerOptionCount(prefix, 1);
		await sidemenuPage.closeWithEscape();
	});

	// Removing a workspace leaves its session listed, without a stale label.
	test("Verify a session's workspace label goes once its workspace is removed", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		const folder = await workspaceFolder();
		const name = path.basename(folder);
		const workspaceId = await sessionListPage.createWorkspaceAt(folder, name);
		seededSessions = [
			await sessionListPage.seedSessionInWorkspace(DATA.locationLabel, workspaceId),
		];
		await sessionListPage.reloadWindow();
		restoreWorkspaceShownOnRows = true;
		await sidemenuPage.setWorkspaceShownOnRows(true);
		await sessionListPage.verifyRowLocation(DATA.locationLabel, name);

		await sessionListPage.removeWorkspace(workspaceId);

		await sessionListPage.verifyListed(DATA.locationLabel);
		await sessionListPage.verifyNoRowLocation(DATA.locationLabel);
	});

	// Sessions started without a title are stamped "New session - <time>", so
	// several of them still read apart in the list.
	test("Verify several default-titled sessions are all listed apart", async ({
		sessionListPage,
	}) => {
		const { count, title } = DATA.defaultTitled;
		seededSessions = await sessionListPage.seedSessions(Array.from({ length: count }, () => ""));
		await sessionListPage.reloadWindow();

		await sessionListPage.verifyRowsStartingWith(`${title} - `, count);
	});

	// The expanded Archived shelf is part of the same virtualized list, so a
	// long archive mounts only the rows near the viewport.
	test("Verify the expanded Archived shelf mounts only part of a long archive", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		const { count, prefix } = DATA.archivedHistory;
		seededSessions = await sessionListPage.seedSessions(
			Array.from({ length: count }, (_, index) => `${prefix} ${index}`),
		);
		await sessionListPage.archiveSessions(seededSessions);
		await sessionListPage.reloadWindow();

		await sidemenuPage.expandArchivedShelf();
		await sessionListPage.verifyArchivedListed(`${prefix} ${count - 1}`);
		await sessionListPage.verifyFewerArchivedRowsMountedThan(count);
	});

	// Each toggle is a round trip to main; fired back to back they must
	// settle on the last one, not on whichever answer arrives last.
	test("Verify rapid pin and archive toggles settle on the last action", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		const { title, rounds } = DATA.rapidToggle;
		seededSessions = await sessionListPage.seedSessions([title]);
		await sessionListPage.reloadWindow();

		await toggleRapidly(sessionListPage, title, rounds);
		await sidemenuPage.verifyNoPinnedShelf();

		await sessionListPage.togglePinWithoutWaiting(title);
		await sidemenuPage.verifyPinnedShelfVisible();

		await sessionListPage.archiveWithoutWaiting(title);
		await sidemenuPage.expandArchivedShelf();
		await sessionListPage.restoreWithoutWaiting(title);
		await sessionListPage.verifyActiveListed(title);

		await sessionListPage.reloadWindow();
		await sessionListPage.verifyActiveListed(title);
		await sidemenuPage.verifyPinnedShelfVisible();
	});
});
