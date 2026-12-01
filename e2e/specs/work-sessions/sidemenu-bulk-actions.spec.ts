import { test } from "../../fixtures/work-sessions/sidemenu-bulk.js";

const FIRST = "Archived one";
const SECOND = "Archived two";

/**
 * Restoring a selection of archived sessions from the list's bulk menu.
 *
 * Its own file, with no session started and none open: Meta-click adds the
 * open session to the selection, which would make the bulk menu act on a third
 * session this has nothing to say about.
 */
test.describe("Side menu bulk actions @packaged", () => {
	let seeded: string[] = [];

	test.afterEach(async ({ sessionListPage }) => {
		await sessionListPage.removeSessions(seeded.splice(0));
	});

	// Cancel is the only one of the dialog's three choices that keeps the
	// sessions, and it acts on all of them at once.
	test("cancelling a bulk delete keeps every selected session", async ({ sessionListPage }) => {
		const [first, second] = ["Bulk cancel one", "Bulk cancel two"];
		seeded = await sessionListPage.seedSessions([first, second]);
		await sessionListPage.reloadWindow();

		await sessionListPage.selectWithMetaClick(first);
		await sessionListPage.selectWithMetaClick(second);
		await sessionListPage.openSelectionMenu(second);
		await sessionListPage.verifySelectionCount(2);

		await sessionListPage.openBulkDelete();
		await sessionListPage.cancelBulkDelete();

		await sessionListPage.verifyListed(first);
		await sessionListPage.verifyListed(second);
	});

	// The empty area clears the selection on a plain click (covered at the
	// component tier), and a right-click is not a click: it opens no menu of
	// its own and leaves the selection standing.
	test("right-clicking below the rows opens no menu and keeps the selection", async ({
		sessionListPage,
	}) => {
		const [first, second] = ["Bulk right-click one", "Bulk right-click two"];
		seeded = await sessionListPage.seedSessions([first, second]);
		await sessionListPage.reloadWindow();

		await sessionListPage.selectWithMetaClick(first);
		await sessionListPage.selectWithMetaClick(second);
		await sessionListPage.verifySelectionHintCount(2);

		await sessionListPage.rightClickBelowRows();

		await sessionListPage.verifyRowMenuClosed();
		await sessionListPage.verifySelectionHintCount(2);
	});

	test("restores an archived selection, and offers no Archive for it", async ({
		sidemenuPage,
		sessionListPage,
	}) => {
		seeded = await sessionListPage.seedSessions([FIRST, SECOND]);
		await sessionListPage.reloadWindow();

		await sessionListPage.archive(FIRST);
		await sessionListPage.archive(SECOND);
		await sidemenuPage.expandArchivedShelf();

		await sessionListPage.selectWithMetaClick(FIRST);
		await sessionListPage.selectWithMetaClick(SECOND);
		await sessionListPage.openSelectionMenu(SECOND);
		await sessionListPage.verifySelectionCount(2);
		// Archiving is meaningless for a selection that is already archived.
		await sessionListPage.verifyBulkArchiveAbsent();

		await sessionListPage.restoreSelection();
		await sessionListPage.verifyActiveListed(FIRST);
		await sessionListPage.verifyActiveListed(SECOND);
	});
});
