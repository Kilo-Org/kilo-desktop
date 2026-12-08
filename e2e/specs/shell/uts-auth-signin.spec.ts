import { test } from "../../fixtures/shell/uts-auth.js";
import {
	managedStatus,
	organizationProfile,
	personalProfile,
	profileWithBalance,
	UTS_ATTEMPT_ID,
	UTS_DEVICE_CODE,
	UTS_DEVICE_URL,
	UTS_DISPLAY_NAME,
	UTS_EMAIL,
	UTS_FALLBACK_CODE,
	UTS_FALLBACK_INSTRUCTIONS,
	UTS_FALLBACK_URL,
	UTS_ORGANIZATION_EMAIL,
	utsAuthCopy,
	utsAuthLinks,
} from "../../testdata/uts-auth.js";
import type { UtsAuthPage } from "../../pages/shell/uts-auth-page.js";
import type { UtsAuthStub } from "../../utils/uts-auth-stub.js";

/** Signs in through the Account row with every wire answer already in place. */
async function signInThroughUi(
	utsAuth: UtsAuthStub,
	utsAuthPage: UtsAuthPage,
	profile: unknown,
	email: string,
): Promise<void> {
	utsAuth.setAuthStatus(managedStatus.signedIn);
	utsAuth.setProfile(profile);
	await utsAuthPage.clickSignIn();
	await utsAuthPage.verifySignedIn(email);
}

test.beforeEach(async ({ appShellPage, utsAuthPage }) => {
	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettingsIfClosed();
	await utsAuthPage.openAccountSection();
	await utsAuthPage.verifySignedOutSummary();
});

test.describe("UTS managed sign-in", () => {
	test("reads the real bundled Kilo CLI when the stub is detached @smoke", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		// The launch env names a case-variant issuer the Kilo server manager must
		// scrub; the real CLI still answers, so the app settles signed out rather
		// than crashing or hanging on the account read.
		await utsAuth.verifyLaunchEnvValue(
			"kilo_cli_token_issuer",
			"legacy",
			"The app should be launched with the case-variant issuer env",
		);
		const stubReads = utsAuth.requestCount("authStatus");
		await utsAuth.detach();
		await utsAuth.refreshAccount();
		await utsAuthPage.verifySignedOutSummary();
		await utsAuth.verifyNoNewRequests(
			"authStatus",
			stubReads,
			"The detached stub must not answer the real CLI's account read",
		);
		// With only the bundled CLI answering, prove it is the pinned binary the
		// server manager started and that its own loopback account route returns
		// HTTP 200 JSON behind the app's Basic credential. The UI's signed-out row
		// alone cannot tell that apart from a failed read.
		await utsAuthPage.verifyRealCliAccountStatus();
		await utsAuth.attach();
		await utsAuth.refreshAccount();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("completes an ordinary device sign-in through every phase @smoke", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const authorize = utsAuth.gate("authorize");
		const callback = utsAuth.gate("callback");
		const dispose = utsAuth.gate("dispose");

		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyInitiating();
		await utsAuthPage.verifySidebarSigningIn();
		const authorizeGate = await authorize;
		await utsAuth.verifyBasicAuthorization(
			"authorize",
			"Starting a sign-in should authenticate to the CLI",
		);
		await utsAuth.verifyDirectoryQuery("authorize", "The sign-in should name the CLI's directory");
		await utsAuth.verifyBody(
			"authorize",
			{ method: 0 },
			"An ordinary sign-in should ask for the device method only",
		);

		await authorizeGate.respond(200, {
			url: UTS_DEVICE_URL,
			attemptID: UTS_ATTEMPT_ID,
			expiresAt: Date.now() + 300_000,
		});
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		await utsAuthPage.verifyOpenedUrl(UTS_DEVICE_URL);

		await utsAuthPage.clickOpenBrowser();
		await utsAuthPage.verifyOpenedUrls([UTS_DEVICE_URL, UTS_DEVICE_URL]);
		await utsAuthPage.clickCopyCode();
		await utsAuthPage.verifyCopiedText(UTS_DEVICE_CODE);
		await utsAuthPage.clickCopyLink();
		await utsAuthPage.verifyCopiedText(UTS_DEVICE_URL);

		const callbackGate = await callback;
		await utsAuth.verifyBody(
			"callback",
			{ method: 0, attemptID: UTS_ATTEMPT_ID },
			"The callback should name the attempt it completes",
		);
		await callbackGate.respond(200, true);
		await utsAuthPage.verifyFinishing();

		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		const disposeGate = await dispose;
		await disposeGate.respond(200, true);
		await utsAuthPage.verifySignedIn(UTS_EMAIL);
		await utsAuthPage.verifyBalance("$24.50");
		await utsAuthPage.verifyPassUsage("$4 / $10", "+$2.00 bonus");
		await utsAuthPage.verifyNoOrganizationSwitcher();

		await utsAuthPage.clickTopUp();
		await utsAuthPage.verifyOpenedUrl(utsAuthLinks.credits);
		await utsAuthPage.clickDashboard();
		await utsAuthPage.verifyOpenedUrl(utsAuthLinks.profile);
		await utsAuth.verifyRequestCount(
			"dispose",
			1,
			"Finishing the sign-in should reload the CLI's instance once",
		);

		utsAuth.setProfile(profileWithBalance(30.25));
		await utsAuthPage.clickRefreshBalance();
		await utsAuthPage.verifyBalance("$30.25");
		await utsAuthPage.verifySidebarSignedIn(UTS_DISPLAY_NAME);
	});

	test("keeps the CLI's device deadline across leaving Account settings", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const callback = utsAuth.gate("callback");
		const authorize = utsAuth.gate("authorize");
		await utsAuthPage.clickSignIn();
		const authorizeGate = await authorize;
		await authorizeGate.respond(200, {
			url: UTS_DEVICE_URL,
			attemptID: "att-deadline-1",
			expiresAt: Date.now() + 90_000,
		});
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		await utsAuthPage.verifyCountdownWithin(90);
		// Let the absolute deadline tick down first, so a remount that restarted
		// the full interval would show more time than this.
		await utsAuthPage.waitForCountdownBelow(90);
		const before = await utsAuthPage.readCountdownSeconds();

		// AI Providers replaces the Account page, unmounting the device panel.
		await utsAuthPage.openAiProvidersSection();
		await utsAuthPage.openAccountSection();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		await utsAuthPage.verifyCountdownContinues(before);

		const callbackGate = await callback;
		await utsAuthPage.clickCancel();
		await callbackGate.waitForAbort();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("renders an organization account without Kilo Pass or a switcher", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		await signInThroughUi(utsAuth, utsAuthPage, organizationProfile, UTS_ORGANIZATION_EMAIL);
		await utsAuthPage.verifyBalance("$15.00");
		await utsAuthPage.verifyNoPassSection();
		await utsAuthPage.verifyNoOrganizationSwitcher();
	});

	test("takes the device code from the instructions and omits a missing countdown", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const callback = utsAuth.gate("callback");
		utsAuth.setReply("authorize", {
			body: {
				url: UTS_FALLBACK_URL,
				instructions: UTS_FALLBACK_INSTRUCTIONS,
				attemptID: "att-fallback-1",
			},
		});
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_FALLBACK_CODE, { countdown: false });
		const callbackGate = await callback;
		await utsAuthPage.verifySidebarSigningIn();
		await utsAuthPage.clickCancel();
		await callbackGate.waitForAbort();
		await utsAuth.verifyRequestAborted("callback", "Cancelling should drop the waiting callback");
		await utsAuthPage.verifySignedOutSummary();
	});

	test("cancels while initiating and ends the late attempt on the server", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const authorize = utsAuth.gate("authorize");
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyInitiating();
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifySignedOutSummary();

		const authorizeGate = await authorize;
		await authorizeGate.respond(200, {
			url: UTS_DEVICE_URL,
			attemptID: "att-late-1",
			expiresAt: Date.now() + 300_000,
		});
		await utsAuth.verifyAttemptQuery(
			"cancel",
			"att-late-1",
			"A cancelled sign-in should end the attempt its late authorize named",
		);
		await utsAuthPage.verifySignedOutSummary();
		await utsAuthPage.verifyDevicePanelClosed();
	});

	test("cancels while waiting through 404, 409 and 500, then recovers", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		// 404: the CLI restarted or already dropped the attempt — the cancel counts as done.
		const notFoundCallback = utsAuth.gate("callback");
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		utsAuth.setReply("cancel", { status: 404, body: { message: "not found" } });
		const notFoundGate = await notFoundCallback;
		await utsAuthPage.clickCancel();
		await notFoundGate.waitForAbort();
		await utsAuthPage.verifySignedOutSummary();

		// 409 invalid_request: the attempt is already gone, same outcome.
		const goneCallback = utsAuth.gate("callback");
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		utsAuth.setReply("cancel", { status: 409, body: { error: "invalid_request" } });
		const goneGate = await goneCallback;
		await utsAuthPage.clickCancel();
		await goneGate.waitForAbort();
		await utsAuthPage.verifySignedOutSummary();

		// 500: the CLI still holds the attempt, so the panel keeps it cancellable.
		const stuckCallback = utsAuth.gate("callback");
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		utsAuth.setReply("cancel", { status: 500, body: { message: "boom" } });
		const stuckGate = await stuckCallback;
		await utsAuthPage.clickCancel();
		await stuckGate.waitForAbort();
		await utsAuthPage.verifyDeviceError(utsAuthCopy.cancelFailed);

		const authorizeBaseline = utsAuth.requestCount("authorize");
		const cancelBaseline = utsAuth.requestCount("cancel");
		utsAuth.setReply("cancel", { body: true });
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickRetry();
		await utsAuth.verifyRequestCount(
			"cancel",
			cancelBaseline + 1,
			"Try again should cancel the attempt the CLI still holds",
		);
		await utsAuth.verifyRequestCount(
			"authorize",
			authorizeBaseline + 1,
			"A still signed-out CLI should start a fresh authorize",
		);
		await utsAuth.verifyRequestOrder(
			["cancel", "authorize"],
			"Try again should end the stale attempt before starting another",
		);
		await utsAuthPage.verifySignedOutSummary();

		// A cancel whose reply was lost may hide a committed sign-in: the retry
		// cancels, re-reads, and finishes signed in without a second authorize.
		const lostCallback = utsAuth.gate("callback");
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		utsAuth.setReply("cancel", { status: 500, body: { message: "boom" } });
		const lostGate = await lostCallback;
		await utsAuthPage.clickCancel();
		await lostGate.waitForAbort();
		await utsAuthPage.verifyDeviceError(utsAuthCopy.cancelFailed);

		const committedBaseline = utsAuth.requestCount("authorize");
		utsAuth.setReply("cancel", { body: true });
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		await utsAuthPage.clickRetry();
		await utsAuthPage.verifySignedIn(UTS_EMAIL);
		await utsAuth.verifyNoNewRequests(
			"authorize",
			committedBaseline,
			"A committed sign-in should not start a second authorize",
		);
	});
});
