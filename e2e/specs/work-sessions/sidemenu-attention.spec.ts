import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";
import { test } from "../../fixtures/work-sessions/sidemenu-attention.js";
import { sessionEdgeData } from "../../testdata/work-sessions/session-edge.js";
import { sessionListData } from "../../testdata/work-sessions/session-list.js";

const ATTENTION = sessionEdgeData.attention;

/**
 * The side menu's section order when a session needs attention and another
 * is pinned.
 *
 * The two tiers disagree: `buildSessionListSections` (unit-covered) puts
 * "Needs attention" first, but `flattenSessionList` in SessionList.tsx
 * renders every pinned section before the rest, so the window shows Pinned
 * on top. This pins what the user sees today; which order is intended is an
 * open product question.
 *
 * The chat-completions stub answers this prompt with a shell call, and Manual
 * approval holds it until the test deletes the session.
 */
test.describe("Side menu with a session needing attention @packaged", () => {
	const seeded: string[] = [];

	test.afterEach(async ({ sessionListPage }) => {
		await sessionListPage.removeSessions(seeded.splice(0));
	});

	test("Verify the Pinned shelf is listed above a session needing attention", async ({
		appShellPage,
		chatApprovalSelectorPage,
		chatStubProviderPage,
		chatComposerPage,
		chatModelSelectorPage,
		sidemenuPage,
		sessionListPage,
	}) => {
		seeded.push(...(await sessionListPage.seedSessions([ATTENTION.pinned])));
		await appShellPage.openSettings();
		await chatStubProviderPage.configureStubProvider();
		await appShellPage.leaveSettings();
		await sessionListPage.pin(ATTENTION.pinned);

		await chatComposerPage.openDraft();
		await chatApprovalSelectorPage.openApprovalSelector();
		await chatApprovalSelectorPage.selectManualApproval();
		await chatModelSelectorPage.openModelSelector();
		await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
		await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);
		await chatComposerPage.send(ATTENTION.prompt);
		await chatComposerPage.verifyChatStarted(ATTENTION.prompt);
		seeded.push(await sessionListPage.nameOpenSession(ATTENTION.title));
		await sessionListPage.verifyRequiresApproval(ATTENTION.title);

		await sidemenuPage.verifyPinnedShelfVisible();
		await sessionListPage.verifyShelfOrder([
			sessionListData.pinnedShelfLabel,
			sessionListData.attentionShelfLabel,
		]);
	});
});
