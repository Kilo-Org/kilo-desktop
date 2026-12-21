import { onboardingTest, test } from "../../fixtures/shell/uts-auth.js";
import {
	managedStatus,
	personalDisabledAuthorizedOrgProfile,
	personalDisabledPendingOrgProfile,
	personalWithOrgProfile,
	UTS_DEVICE_CODE,
	UTS_DEVICE_URL,
	UTS_DISPLAY_NAME,
	UTS_EMAIL,
	UTS_ORG_ATTEMPT_ID,
	UTS_ORG_DEVICE_CODE,
	UTS_ORG_DEVICE_URL,
	UTS_ORG_ID,
	UTS_ORG_NAME,
} from "../../testdata/uts-auth.js";

test.describe("UTS managed organization authorization", () => {
	test.beforeEach(async ({ appShellPage, utsAuthPage }) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettingsIfClosed();
		await utsAuthPage.openAccountSection();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("auto-authorizes a required SSO organization after sign-in when personal access is disabled @smoke", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const callback = utsAuth.gate("callback");
		const orgStart = utsAuth.gate("orgStart");
		const orgComplete = utsAuth.gate("orgComplete");

		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		await utsAuthPage.verifyOpenedUrl(UTS_DEVICE_URL);

		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalDisabledPendingOrgProfile);
		const callbackGate = await callback;
		await callbackGate.respond(200, true);

		const orgStartGate = await orgStart;
		await utsAuth.verifyBody(
			"orgStart",
			{ organizationId: UTS_ORG_ID, flow: "device" },
			"Sign-in with personal access disabled should automatically request policy authorization for the sole organization",
		);
		await orgStartGate.respond(200, {
			status: "pending",
			attemptID: UTS_ORG_ATTEMPT_ID,
			kind: "device",
			url: "https://uts.kilo.test/device",
			completeUrl: UTS_ORG_DEVICE_URL,
			code: UTS_ORG_DEVICE_CODE,
			expiresAt: Date.now() + 300_000,
		});

		await utsAuthPage.verifyOrgWaiting(UTS_ORG_DEVICE_CODE);
		await utsAuthPage.verifySidebarAuthorizingOrg();
		await utsAuthPage.verifyOpenedUrl(UTS_ORG_DEVICE_URL);
		await utsAuthPage.clickOrgCopyCode();
		await utsAuthPage.verifyCopiedText(UTS_ORG_DEVICE_CODE);

		utsAuth.setProfile(personalDisabledAuthorizedOrgProfile);
		const orgCompleteGate = await orgComplete;
		await utsAuth.verifyBody(
			"orgComplete",
			{ attemptID: UTS_ORG_ATTEMPT_ID },
			"Completing org authorization should send the pending attemptID",
		);
		await orgCompleteGate.respond(200, true);

		await utsAuthPage.verifyOrgAuthIdle();
		await utsAuthPage.verifySignedIn(UTS_EMAIL);
		await utsAuthPage.verifyBalance("$450.00");
		await utsAuthPage.verifyOrgSelectorLabel(UTS_ORG_NAME);
	});

	test("switches between Personal and an SSO organization with cancel and retry recovery", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalWithOrgProfile);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifySignedIn(UTS_EMAIL);
		await utsAuthPage.verifyOrgSelectorLabel("Personal");

		const orgStart = utsAuth.gate("orgStart");
		const orgComplete = utsAuth.gate("orgComplete");
		const orgCancel = utsAuth.gate("orgCancel");

		await utsAuthPage.selectOrganizationOption(UTS_ORG_NAME);
		const startGate = await orgStart;
		await startGate.respond(200, {
			status: "pending",
			attemptID: UTS_ORG_ATTEMPT_ID,
			kind: "device",
			url: "https://uts.kilo.test/device",
			completeUrl: UTS_ORG_DEVICE_URL,
			code: UTS_ORG_DEVICE_CODE,
			expiresAt: Date.now() + 300_000,
		});
		await utsAuthPage.verifyOrgWaiting(UTS_ORG_DEVICE_CODE);

		const completeGate = await orgComplete;
		await utsAuthPage.clickOrgCancel();
		const cancelGate = await orgCancel;
		await cancelGate.respond(200, true);
		await completeGate.waitForAbort();
		await utsAuthPage.verifyOrgAuthIdle();
		await utsAuthPage.verifyOrgSelectorLabel("Personal");

		// Retry switching: first fail with a retryable error, then succeed cleanly.
		utsAuth.enqueue("orgStart", () => ({
			status: 409,
			body: { error: "unavailable", message: "Kilo account service is temporarily unavailable." },
		}));
		await utsAuthPage.selectOrganizationOption(UTS_ORG_NAME);
		await utsAuthPage.verifyOrgError("temporarily unavailable");

		utsAuth.setReply("orgStart", { body: { status: "completed" } });
		utsAuth.setProfile({
			...personalWithOrgProfile,
			currentOrgId: UTS_ORG_ID,
			balance: { balance: 450 },
			balanceScope: "organization",
			accountVersion: "v-switched-org",
		});
		await utsAuthPage.clickOrgRetry();
		await utsAuthPage.verifyOrgAuthIdle();
		await utsAuthPage.verifyBalance("$450.00");
		await utsAuthPage.verifyOrgSelectorLabel(UTS_ORG_NAME);
	});

	test("flags required organization authorization in sidebar and Account panel when user cancels auto-start", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const callback = utsAuth.gate("callback");
		const orgStart = utsAuth.gate("orgStart");
		const orgComplete = utsAuth.gate("orgComplete");
		const orgCancel = utsAuth.gate("orgCancel");

		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);

		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalDisabledPendingOrgProfile);
		const callbackGate = await callback;
		await callbackGate.respond(200, true);

		const startGate = await orgStart;
		await startGate.respond(200, {
			status: "pending",
			attemptID: UTS_ORG_ATTEMPT_ID,
			kind: "device",
			url: "https://uts.kilo.test/device",
			completeUrl: UTS_ORG_DEVICE_URL,
			code: UTS_ORG_DEVICE_CODE,
			expiresAt: Date.now() + 300_000,
		});
		await utsAuthPage.verifyOrgWaiting(UTS_ORG_DEVICE_CODE);

		const completeGate = await orgComplete;
		await utsAuthPage.clickOrgCancel();
		const cancelGate = await orgCancel;
		await cancelGate.respond(200, true);
		await completeGate.waitForAbort();

		await utsAuthPage.verifyOrgAuthIdle();
		await utsAuthPage.verifyOrgRequiredBanner();
		await utsAuthPage.verifySidebarOrgRequired();

		utsAuth.setReply("orgStart", { body: { status: "completed" } });
		utsAuth.setProfile(personalDisabledAuthorizedOrgProfile);
		await utsAuthPage.clickAuthorizeOrg();
		await utsAuthPage.verifyOrgAuthIdle();
		await utsAuthPage.verifyBalance("$450.00");
		await utsAuthPage.verifyOrgSelectorLabel(UTS_ORG_NAME);
	});
});

onboardingTest.describe("UTS onboarding required organization gate", () => {
	onboardingTest(
		"blocks Continue in onboarding until the required organization is authorized",
		async ({ utsAuth, utsAuthPage }) => {
			await utsAuthPage.advancePastWelcome();
			await utsAuthPage.verifySignInWithKiloStep();
			const callback = utsAuth.gate("callback");
			const orgStart = utsAuth.gate("orgStart");
			const orgComplete = utsAuth.gate("orgComplete");

			await utsAuthPage.clickOnboardingSignIn();
			await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);

			utsAuth.setAuthStatus(managedStatus.signedIn);
			utsAuth.setProfile(personalDisabledPendingOrgProfile);
			const callbackGate = await callback;
			await callbackGate.respond(200, true);

			const orgStartGate = await orgStart;
			await orgStartGate.respond(200, {
				status: "pending",
				attemptID: UTS_ORG_ATTEMPT_ID,
				kind: "device",
				url: "https://uts.kilo.test/device",
				completeUrl: UTS_ORG_DEVICE_URL,
				code: UTS_ORG_DEVICE_CODE,
				expiresAt: Date.now() + 300_000,
			});
			await utsAuthPage.verifyOrgWaiting(UTS_ORG_DEVICE_CODE);

			utsAuth.setProfile(personalDisabledAuthorizedOrgProfile);
			const orgCompleteGate = await orgComplete;
			await orgCompleteGate.respond(200, true);

			await utsAuthPage.verifyOnboardingSignedIn(UTS_DISPLAY_NAME, UTS_EMAIL);
			await utsAuthPage.clickOnboardingContinue();
		},
	);
});
