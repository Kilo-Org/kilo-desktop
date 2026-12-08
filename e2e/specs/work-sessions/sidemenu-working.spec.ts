import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/work-sessions/sidemenu-working.js";
import type { ChatComposerPage } from "../../pages/chat/chat-composer-page.js";
import type { ChatModelSelectorPage } from "../../pages/chat/chat-model-selector-page.js";
import type { ChatStubProviderPage } from "../../pages/chat/chat-stub-provider-page.js";
import type { AppShellPage } from "../../pages/shell/app-shell.js";
import type { SessionListPage } from "../../pages/work-sessions/session-list-page.js";
import { sessionNegativeData } from "../../testdata/work-sessions/session-negative.js";

const WORKING = sessionNegativeData.working;

/**
 * Starts a chat on the stub provider with a prompt whose reply the stub
 * holds open, names its session, and waits for the row to show it working.
 * Returns the session's id for teardown.
 */
async function startWorkingSession(pages: {
	appShellPage: AppShellPage;
	chatStubProviderPage: ChatStubProviderPage;
	chatComposerPage: ChatComposerPage;
	chatModelSelectorPage: ChatModelSelectorPage;
	sessionListPage: SessionListPage;
}): Promise<string> {
	await pages.appShellPage.openSettings();
	await pages.chatStubProviderPage.configureStubProvider();
	await pages.appShellPage.leaveSettings();
	await pages.chatComposerPage.openDraft();
	await pages.chatModelSelectorPage.openModelSelector();
	await pages.chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
	await pages.chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
	await pages.chatComposerPage.send(WORKING.prompt);
	await pages.chatComposerPage.verifyChatStarted(WORKING.prompt);
	const id = await pages.sessionListPage.nameOpenSession(WORKING.title);
	await pages.sessionListPage.verifyWorking(WORKING.title);
	return id;
}

/**
 * The side menu while a session's chat is still working. Archiving is only
 * allowed once a chat is idle or done (`sessionRowCapabilities`): the
 * selection menu skips a working session, while the row menu still offers
 * Archive for it.
 *
 * The chat-completions stub holds this prompt's reply open, so the chat stays
 * working until the test deletes the session.
 */
test.describe("Side menu with a working session @packaged", () => {
	const seeded: string[] = [];

	test.afterEach(async ({ sessionListPage }) => {
		await sessionListPage.removeSessions(seeded.splice(0));
	});

	test("Verify a working session is left out of the selection's Archive", async ({
		appShellPage,
		chatStubProviderPage,
		chatComposerPage,
		chatModelSelectorPage,
		sidemenuPage,
		sessionListPage,
	}) => {
		seeded.push(
			await startWorkingSession({
				appShellPage,
				chatStubProviderPage,
				chatComposerPage,
				chatModelSelectorPage,
				sessionListPage,
			}),
		);

		seeded.push(...(await sessionListPage.seedSessions([WORKING.idle])));
		await sessionListPage.selectWithMetaClick(WORKING.idle);
		await sessionListPage.openSelectionMenu(WORKING.idle);
		await sessionListPage.verifySelectionCount(2);
		await sessionListPage.verifyBulkArchiveOffers("Archive 1 session");
		await sidemenuPage.closeWithEscape();
	});

	// The row menu's Archive is gated only on `archived`, not on the chat
	// being idle, so it is offered for a working session too.
	test("Verify a working session's own row menu still offers Archive", async ({
		appShellPage,
		chatStubProviderPage,
		chatComposerPage,
		chatModelSelectorPage,
		sidemenuPage,
		sessionListPage,
	}) => {
		seeded.push(
			await startWorkingSession({
				appShellPage,
				chatStubProviderPage,
				chatComposerPage,
				chatModelSelectorPage,
				sessionListPage,
			}),
		);

		await sessionListPage.openRowMenu(WORKING.title);
		await sessionListPage.verifyRowMenuOffersArchive();
		await sidemenuPage.closeWithEscape();
	});
});
