import { test } from "../../fixtures/shell/uts-auth.js";
import type { UtsAuthPage } from "../../pages/shell/uts-auth-page.js";
import {
	managedStatus,
	personalProfile,
	UTS_DEVICE_CODE,
	UTS_DISPLAY_NAME,
	UTS_EMAIL,
	utsAuthCopy,
} from "../../testdata/uts-auth.js";
import type { UtsAuthStub } from "../../utils/uts-auth-stub.js";

/** Signs in through the Account row with every wire answer already in place. */
async function signInThroughAccount(utsAuth: UtsAuthStub, utsAuthPage: UtsAuthPage): Promise<void> {
	utsAuth.setAuthStatus(managedStatus.signedIn);
	utsAuth.setProfile(personalProfile);
	await utsAuthPage.clickSignIn();
	await utsAuthPage.verifySignedIn(UTS_EMAIL);
}

test.beforeEach(async ({ appShellPage, utsAuthPage }) => {
	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettingsIfClosed();
	await utsAuthPage.openAccountSection();
	await utsAuthPage.verifySignedOutSummary();
});

test.describe("UTS managed sign-out and account surfaces", () => {
	test("signs out, keeps a durable fence across a restart, and clears it @smoke", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		await signInThroughAccount(utsAuth, utsAuthPage);
		await utsAuthPage.verifyBalance("$24.50");
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickSignOut();
		await utsAuthPage.verifySignedOutSummary();
		await utsAuth.verifyRequestCount(
			"signOut",
			1,
			"Signing out should remove the CLI's credentials",
		);
		await utsAuth.verifyRequestOrder(
			["signOut", "dispose"],
			"Signing out should reload the CLI's instance after removing them",
		);

		// A failed revocation keeps the account as it is and offers a retry.
		await signInThroughAccount(utsAuth, utsAuthPage);
		utsAuth.setReply("signOut", { status: 503, body: { error: "revocation_pending" } });
		await utsAuthPage.clickSignOut();
		await utsAuthPage.verifySignOutFence();
		await utsAuthPage.verifySignedIn(UTS_EMAIL);

		// The fence is durable: it survives a CLI restart and a fresh account read.
		utsAuth.setAuthStatus(managedStatus.revocationPending);
		await utsAuth.restartKiloServer();
		await utsAuthPage.verifySignedOutBehindFence();

		// The Kilo Gateway card enforces the same fence on its own surface.
		await utsAuthPage.openAiProvidersSection();
		await utsAuthPage.verifyProviderSignOutFence();
		utsAuth.setReply("signOut", { body: true });
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickGatewaySignOutRetry();
		await utsAuthPage.verifyGatewaySignedOut();
		await utsAuthPage.openAccountSection();
		await utsAuthPage.verifySignedOutSummary();
		await utsAuthPage.verifySignOutFenceCleared();
	});

	test("offers the durable fence's sign-out retry from the sidebar", async ({
		appShellPage,
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.setAuthStatus(managedStatus.revocationPending);
		await utsAuth.refreshAccount();

		// First prove a failed 503 retry keeps the fence after the signOut RPC itself
		// settles (with status set to pending so nothing else can recreate the notice).
		utsAuth.setAuthStatus(managedStatus.pending);
		utsAuth.setReply("signOut", { status: 503, body: { error: "revocation_pending" } });
		await utsAuth.signOutFromDomain();
		await utsAuth.verifyNoNewRequests(
			"dispose",
			0,
			"A failed fenced sign-out must not dispose the CLI instance",
		);
		await utsAuthPage.verifySignedOutBehindFence();

		// Nothing else is offered in the sidebar while the fence holds: Retry sign out
		// opens Account settings itself and clears the fence once DELETE succeeds.
		await appShellPage.leaveSettings();
		await utsAuthPage.verifySidebarSignOutRetryLabel();
		const sidebarDelete = utsAuth.gate("signOut");
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickSidebarRetrySignOut();
		await utsAuthPage.verifyAccountSectionVisible();
		const deleteAttempt = await sidebarDelete;
		await utsAuthPage.verifySignedOutBehindFence();
		await deleteAttempt.respond(200, true);
		await utsAuthPage.verifySignedOutSummary();
		await utsAuthPage.verifySignOutFenceCleared();
		await utsAuth.verifyRequestCount(
			"dispose",
			1,
			"Clearing the fence should reload the CLI instance once",
		);
	});

	test("refuses to sign in an inactive grant and recovers by signing out", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.setAuthStatus(managedStatus.inactive);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyExpiredSignedOut();
		await utsAuthPage.verifySidebarSignOutLabel();
		await utsAuth.verifySignInRefusedWithoutAuthorize(
			"An inactive grant can only be cleared by signing out",
		);

		await utsAuthPage.openAiProvidersSection();
		await utsAuthPage.verifyGatewayExpired();
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickGatewayLogout();
		await utsAuthPage.verifyGatewaySignedOut();

		await utsAuthPage.openAccountSection();
		await utsAuthPage.verifySignedOutSummary();
		await signInThroughAccount(utsAuth, utsAuthPage);
	});

	test("abandons a device sign-in when the bundled CLI restarts", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const callback = utsAuth.gate("callback");
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		const callbackGate = await callback;
		await utsAuthPage.verifySidebarSigningIn();

		await utsAuth.restartKiloServer();
		await callbackGate.waitForAbort();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("drives the same account actions from the sidebar and AI Providers", async ({
		appShellPage,
		utsAuth,
		utsAuthPage,
	}) => {
		await appShellPage.leaveSettings();

		// Sidebar signed out: one click opens Account and starts the device sign-in.
		await utsAuthPage.verifySidebarSignInLabel("Sign in");
		const sidebarCallback = utsAuth.gate("callback");
		await utsAuthPage.clickSidebarSignIn();
		await utsAuthPage.verifyAccountSectionVisible();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		const sidebarGate = await sidebarCallback;
		await utsAuthPage.clickCancel();
		await sidebarGate.waitForAbort();
		await utsAuthPage.verifySignedOutSummary();

		// Sidebar with a pre-UTS sign-in: the dock offers the managed reconnect.
		utsAuth.setAuthStatus(managedStatus.signedOut, true);
		await utsAuth.refreshAccount();
		await appShellPage.leaveSettings();
		await utsAuthPage.verifySidebarSignInLabel("Reconnect");
		const reconnectCallback = utsAuth.gate("callback");
		await utsAuthPage.clickSidebarSignIn();
		await utsAuthPage.verifyAccountSectionVisible();
		await utsAuth.verifyBody(
			"authorize",
			{ method: 0, flow: "loopback", reconnect: true },
			"The sidebar reconnect should ask for the managed reconnect over loopback",
		);
		const reconnectGate = await reconnectCallback;
		await utsAuthPage.clickCancel();
		await reconnectGate.waitForAbort();
		await utsAuthPage.verifyReconnectOffered();

		// Sidebar signed in: the account menu names the account and signs out.
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		await utsAuth.refreshAccount();
		await appShellPage.leaveSettings();
		await utsAuthPage.verifySidebarSignedIn(UTS_DISPLAY_NAME);
		await utsAuthPage.openSidebarMenu();
		await utsAuthPage.verifySidebarMenu(UTS_DISPLAY_NAME, UTS_EMAIL);
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickSidebarMenuSignOut();
		await utsAuthPage.verifySidebarSignInLabel("Sign in");

		// AI Providers signed out: the card starts the same device sign-in inline.
		await appShellPage.openSettingsIfClosed();
		await utsAuthPage.openAiProvidersSection();
		await utsAuthPage.verifyGatewaySignedOut();
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		await utsAuthPage.clickGatewayLogin();
		await utsAuthPage.verifyGatewaySignedIn(UTS_EMAIL);
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickGatewayLogout();
		await utsAuthPage.verifyGatewaySignedOut();

		// AI Providers with a pre-UTS sign-in offers the reconnect, not Sign in.
		utsAuth.setAuthStatus(managedStatus.signedOut, true);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyGatewayReconnectOffered();
		const providerCallback = utsAuth.gate("callback");
		await utsAuthPage.clickGatewayReconnect();
		await utsAuth.verifyBody(
			"authorize",
			{ method: 0, flow: "loopback", reconnect: true },
			"The provider card's reconnect should ask for the managed reconnect over loopback",
		);
		const providerGate = await providerCallback;
		await utsAuthPage.clickCancel();
		await providerGate.waitForAbort();
		await utsAuthPage.verifyGatewayReconnectOffered();
	});

	test("enforces the sign-in gates across all five states and unlocks Notebooks", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		// 1. Signed out: the gate offers Sign in and starts the account's sign-in.
		await utsAuthPage.openNotebooksSection();
		await utsAuthPage.verifyNotebooksGated(utsAuthCopy.notebooksGate);
		await utsAuthPage.verifyGate(utsAuthCopy.notebooksGate, utsAuthCopy.gateSignIn);
		const gateCallback = utsAuth.gate("callback");
		await utsAuthPage.clickGateButton();
		await utsAuthPage.verifyAccountSectionVisible();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		const gateCallbackRequest = await gateCallback;
		await utsAuthPage.clickCancel();
		await gateCallbackRequest.waitForAbort();
		await utsAuthPage.verifySignedOutSummary();

		// 2. Pre-UTS sign-in: the gate asks for the managed reconnect.
		utsAuth.setAuthStatus(managedStatus.signedOut, true);
		await utsAuth.refreshAccount();
		await utsAuthPage.openNotebooksSection();
		await utsAuthPage.verifyGate(utsAuthCopy.notebooksGateReconnect, utsAuthCopy.gateReconnect);
		const reconnectCallback = utsAuth.gate("callback");
		await utsAuthPage.clickGateButton();
		await utsAuthPage.verifyAccountSectionVisible();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		const reconnectGate = await reconnectCallback;
		await utsAuthPage.clickCancel();
		await reconnectGate.waitForAbort();
		await utsAuthPage.verifyReconnectOffered();

		// 3. A device flow already running: the gate only brings Settings forward.
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuth.refreshAccount();
		utsAuth.enqueue("authorize", () => ({ status: 500, body: { message: "boom" } }));
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyDeviceError("Kilo did not start the sign-in (HTTP 500).");
		const authorizeBaseline = utsAuth.requestCount("authorize");
		const cancelBaseline = utsAuth.requestCount("cancel");
		await utsAuthPage.openNotebooksSection();
		await utsAuthPage.verifyGate(
			utsAuthCopy.notebooksGateActive,
			utsAuthCopy.gateContinueInSettings,
		);
		await utsAuthPage.clickGateButton();
		await utsAuthPage.verifyAccountSectionVisible();
		await utsAuthPage.verifyDeviceError("Kilo did not start the sign-in (HTTP 500).");
		await utsAuth.verifyNoNewRequests(
			"authorize",
			authorizeBaseline,
			"Opening the running sign-in should not start another authorize",
		);
		await utsAuth.verifyNoNewRequests(
			"cancel",
			cancelBaseline,
			"Opening the running sign-in should not cancel it",
		);
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifySignedOutSummary();

		// 4. A durable sign-out fence: the gate finishes the sign-out.
		utsAuth.setAuthStatus(managedStatus.revocationPending);
		await utsAuth.refreshAccount();
		await utsAuthPage.openNotebooksSection();
		await utsAuthPage.verifyGate(
			utsAuthCopy.notebooksGateSignOutFence,
			utsAuthCopy.gateRetrySignOut,
		);
		utsAuth.setAuthStatus(managedStatus.signedOut);
		const signOutBaseline = utsAuth.requestCount("signOut");
		await utsAuthPage.clickGateButton();
		await utsAuth.verifyRequestCount(
			"signOut",
			signOutBaseline + 1,
			"The fence's gate action should remove the CLI's credentials",
		);
		await utsAuthPage.verifyAccountSectionVisible();
		await utsAuthPage.verifySignedOutSummary();

		// 5. An inactive grant: the gate signs out, and signing in then unlocks.
		utsAuth.setAuthStatus(managedStatus.inactive);
		await utsAuth.refreshAccount();
		await utsAuthPage.openEnvironmentsSection();
		await utsAuthPage.verifyGate(utsAuthCopy.environmentsGateExpired, utsAuthCopy.gateSignOut);
		await utsAuthPage.verifyEnvironmentsGated();
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickGateButton();
		await utsAuthPage.verifyAccountSectionVisible();
		await utsAuthPage.verifySignedOutSummary();

		await signInThroughAccount(utsAuth, utsAuthPage);
		await utsAuthPage.openNotebooksUnlocked();
	});
});
