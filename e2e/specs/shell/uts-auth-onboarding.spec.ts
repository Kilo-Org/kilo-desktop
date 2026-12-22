import { onboardingTest as test } from "../../fixtures/shell/uts-auth.js";
import {
	heldProjection,
	managedStatus,
	personalProfile,
	UTS_ATTEMPT_ID,
	UTS_DEVICE_CODE,
	UTS_DEVICE_URL,
	UTS_DISPLAY_NAME,
	UTS_EMAIL,
	utsAuthCopy,
} from "../../testdata/uts-auth.js";

// The sign-in step keeps its state for the life of the profile, so these run in
// order: the first walks every sign-in-step state and signs out, the second
// signs in for good and finishes onboarding.
test.describe("UTS managed sign-in in onboarding", () => {
	test("handles sign-in errors, reconnect, expiry and a sign-out fence", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		await utsAuthPage.verifyWelcomeStep();
		await utsAuthPage.acceptWelcomeTerms();
		await utsAuthPage.verifySignInWithKiloStep();

		// A rate-limited start stays on the sign-in step and cancels cleanly.
		utsAuth.enqueue("authorize", () => ({
			status: 429,
			body: { error: "rate_limited", retryAfterSeconds: 42 },
		}));
		await utsAuthPage.clickOnboardingSignIn();
		await utsAuthPage.verifyDeviceError(utsAuthCopy.rateLimited(42));
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifySignInWithKiloStep();

		// A pre-UTS sign-in asks for the managed reconnect, then holds the account
		// for confirmation before attaching it.
		utsAuth.setAuthStatus(managedStatus.signedOut, true);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyOnboardingReconnectOffered();
		utsAuth.setReply("callback", { body: heldProjection });
		await utsAuthPage.clickOnboardingReconnect();
		await utsAuth.verifyBody(
			"authorize",
			{ method: 0, flow: "loopback", reconnect: true },
			"The onboarding reconnect should ask for the managed reconnect over loopback",
		);
		await utsAuthPage.verifyConfirming();
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		await utsAuthPage.clickConfirm();
		await utsAuthPage.verifyOnboardingSignedIn(UTS_DISPLAY_NAME, UTS_EMAIL);

		// Kilo refusing the stored sign-in marks it expired: only signing out recovers.
		utsAuth.setProfileError(401);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyOnboardingExpired();
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickOnboardingSignOut();
		await utsAuthPage.verifySignInWithKiloStep();

		// A durable revocation fence survives a read and clears on its retry.
		utsAuth.setReply("signOut", { status: 503, body: { error: "revocation_pending" } });
		await utsAuth.signOutFromDomain();
		await utsAuthPage.verifyOnboardingSignOutFence();
		utsAuth.setAuthStatus(managedStatus.revocationPending);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyOnboardingSignOutFence();
		utsAuth.setReply("signOut", { body: true });
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickOnboardingSignOutRetry();
		await utsAuthPage.verifySignInWithKiloStep();
	});

	test("completes a device sign-in and finishes onboarding signed in @smoke", async ({
		appShellPage,
		onboardingPage,
		utsAuth,
		utsAuthPage,
	}) => {
		await utsAuthPage.advancePastWelcome();
		await utsAuthPage.verifySignInWithKiloStep();

		const authorize = utsAuth.gate("authorize");
		const callback = utsAuth.gate("callback");
		await utsAuthPage.clickOnboardingSignIn();
		await utsAuthPage.verifyInitiating();
		const authorizeGate = await authorize;
		await authorizeGate.respond(200, {
			url: UTS_DEVICE_URL,
			attemptID: UTS_ATTEMPT_ID,
			expiresAt: Date.now() + 300_000,
		});
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		await utsAuthPage.verifyOpenedUrl(UTS_DEVICE_URL);

		await utsAuthPage.clickCopyCode();
		await utsAuthPage.verifyCopiedText(UTS_DEVICE_CODE);
		await utsAuthPage.clickOpenBrowser();
		await utsAuthPage.verifyOpenedUrls([UTS_DEVICE_URL, UTS_DEVICE_URL]);

		const callbackGate = await callback;
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		await callbackGate.respond(200, true);
		await utsAuthPage.verifyOnboardingSignedIn(UTS_DISPLAY_NAME, UTS_EMAIL);

		await utsAuthPage.clickOnboardingContinue();
		await onboardingPage.chooseWorkStyle();
		await onboardingPage.skipWorkspace();
		await onboardingPage.verifyClosed();
		await appShellPage.verifyShellIsLoaded();
		await utsAuthPage.verifySidebarSignedIn(UTS_DISPLAY_NAME);
	});
});
