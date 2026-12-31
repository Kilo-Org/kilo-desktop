import { test } from "../../fixtures/shell/uts-auth.js";
import {
	confirmedProjection,
	heldProjection,
	managedStatus,
	personalProfile,
	UTS_ATTEMPT_ID,
	UTS_DEVICE_CODE,
	UTS_DEVICE_URL,
	UTS_EMAIL,
	utsAuthCopy,
} from "../../testdata/uts-auth.js";

/** The fresh attempt this reconnect's authorize returns, so a replay can be matched exactly. */
const REPLAY_ATTEMPT_ID = "att-confirm-replay-1";

test.beforeEach(async ({ appShellPage, utsAuthPage }) => {
	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettingsIfClosed();
	await utsAuthPage.openAccountSection();
	await utsAuthPage.verifySignedOutSummary();
});

test.describe("UTS managed sign-in failures", () => {
	test("bounds rate limits, then reports an in-progress sign-in", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.enqueue("authorize", () => ({
			status: 429,
			body: { error: "rate_limited", retryAfterSeconds: 42 },
		}));
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyDeviceError(utsAuthCopy.rateLimited(42));

		// The CLI's own bound wins over a longer Retry-After header.
		utsAuth.enqueue("authorize", () => ({
			status: 429,
			body: { error: "rate_limited" },
			headers: { "retry-after": "900" },
		}));
		await utsAuthPage.clickRetry();
		await utsAuthPage.verifyDeviceError(utsAuthCopy.rateLimited(600));

		utsAuth.enqueue("authorize", () => ({
			status: 409,
			body: { error: "sign_in_in_progress" },
		}));
		await utsAuthPage.clickRetry();
		await utsAuthPage.verifyDeviceError(utsAuthCopy.signInInProgress);

		await utsAuthPage.clickCancel();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("moves an ordinary sign-in to reconnect when the CLI requires it", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.enqueue("authorize", () => ({
			status: 409,
			body: { error: "reconnect_required" },
		}));
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyDevicePanelClosed();
		await utsAuthPage.verifyReconnectOffered();
	});

	test("surfaces every terminal callback error without a stale attempt", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		const terminal = [
			{ reason: "expired", message: utsAuthCopy.expiredAttempt },
			{ reason: "denied", message: utsAuthCopy.deniedAttempt },
			{ reason: "cancelled", message: utsAuthCopy.cancelledAttempt },
			{ reason: "invalid_request", message: utsAuthCopy.invalidAttempt },
			{ reason: "account_mismatch", message: utsAuthCopy.accountMismatch },
		];
		let first = true;
		for (const entry of terminal) {
			utsAuth.enqueue("callback", () => ({
				status: 409,
				body: { error: entry.reason },
			}));
			if (first) {
				await utsAuthPage.clickSignIn();
				first = false;
			} else {
				await utsAuthPage.clickRetry();
			}
			await utsAuthPage.verifyDeviceError(entry.message);
			await utsAuth.verifyNoNewRequests(
				"cancel",
				0,
				`A terminal ${entry.reason} callback names a dead attempt that must not be cancelled`,
			);
		}
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("recovers from a lost callback reply, signed out or already committed", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.setReply("callback", { status: 500, body: { message: "boom" } });
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyDeviceError("Kilo did not complete the sign-in (HTTP 500).");

		const signedOutAuthorize = utsAuth.requestCount("authorize");
		utsAuth.setReply("cancel", { body: true });
		utsAuth.setAuthStatus(managedStatus.signedOut);
		const retryCallback = utsAuth.gate("callback");
		await utsAuthPage.clickRetry();
		await utsAuth.verifyRequestOrder(
			["cancel", "authorize"],
			"Retrying a lost callback should cancel its attempt before starting another",
		);
		await utsAuth.verifyRequestCount(
			"authorize",
			signedOutAuthorize + 1,
			"A still signed-out CLI should start a fresh authorize",
		);
		const retryGate = await retryCallback;
		await utsAuthPage.clickCancel();
		await retryGate.waitForAbort();
		await utsAuthPage.verifySignedOutSummary();
		// The reply may have hidden a committed sign-in: the retry re-reads and
		// settles signed in without authorizing again.
		utsAuth.setReply("callback", { status: 500, body: { message: "boom" } });
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyDeviceError("Kilo did not complete the sign-in (HTTP 500).");
		const committedAuthorize = utsAuth.requestCount("authorize");
		utsAuth.setReply("cancel", { body: true });
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		await utsAuthPage.clickRetry();
		await utsAuthPage.verifySignedIn(UTS_EMAIL);
		await utsAuth.verifyNoNewRequests(
			"authorize",
			committedAuthorize,
			"A committed sign-in should not authorize again",
		);
	});

	test("completes a legacy reconnect through confirmation, busy, cancel and mismatch", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.setAuthStatus(managedStatus.signedOut, true);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyReconnectOffered();

		// A managed reconnect asks the person to confirm the verified account.
		utsAuth.setReply("callback", { body: heldProjection });
		await utsAuthPage.clickReconnect();
		await utsAuthPage.verifyConfirming();
		await utsAuthPage.verifySidebarSigningIn();
		await utsAuth.verifyBody(
			"authorize",
			{ method: 0, flow: "loopback", reconnect: true },
			"Reconnecting should ask the CLI for the managed reconnect over loopback",
		);

		// A confirm in flight disables both controls, and a busy CLI keeps the panel.
		const busyConfirm = utsAuth.gate("confirm");
		await utsAuthPage.clickConfirm();
		await utsAuthPage.verifySubmittingConfirmation();
		const busyGate = await busyConfirm;
		await utsAuth.verifyBody(
			"confirm",
			{ attemptID: UTS_ATTEMPT_ID },
			"Confirming should name the held attempt",
		);
		await busyGate.respond(409, { error: "account_busy" });
		await utsAuthPage.verifyConfirmError(utsAuthCopy.confirmAccountBusy);

		// Cancelling a held reconnect keeps the panel while the CLI still holds it.
		utsAuth.setReply("cancel", { status: 500, body: { message: "boom" } });
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifyConfirmError(utsAuthCopy.cancelFailed);
		utsAuth.setReply("cancel", { body: true });
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifyDevicePanelClosed();
		await utsAuthPage.verifyReconnectOffered();

		// A lost confirm reply is reconciled only by replaying this exact attempt's
		// callback; a generic signed-in status could belong to another host.
		utsAuth.enqueue("authorize", () => ({
			body: {
				url: UTS_DEVICE_URL,
				attemptID: REPLAY_ATTEMPT_ID,
				expiresAt: Date.now() + 300_000,
			},
		}));
		await utsAuthPage.clickReconnect();
		await utsAuthPage.verifyConfirming();
		const replayCallback = utsAuth.gate("callback");
		utsAuth.setReply("callback", { body: { ...heldProjection, confirmationRequired: false } });
		// The CLI keeps reporting a signed-out account while confirm fails, so no
		// generic status can be mistaken for this attempt's proof.
		utsAuth.setAuthStatus(managedStatus.signedOut, true);
		utsAuth.enqueue("confirm", () => ({ status: 500, body: { message: "boom" } }));
		await utsAuthPage.clickConfirm();
		const replay = await replayCallback;
		await utsAuth.verifyRecordedBody(
			replay.request,
			{ method: 0, attemptID: REPLAY_ATTEMPT_ID },
			"The lost confirm should replay the exact held attempt's callback",
		);
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfile(personalProfile);
		await replay.respond(200, confirmedProjection);
		await utsAuthPage.verifySignedIn(UTS_EMAIL);

		// A terminal confirm error ends the attempt and retries as a reconnect.
		utsAuth.setAuthStatus(managedStatus.signedOut, true);
		await utsAuthPage.clickSignOut();
		await utsAuthPage.verifyReconnectOffered();
		utsAuth.setReply("callback", { body: heldProjection });
		await utsAuthPage.clickReconnect();
		await utsAuthPage.verifyConfirming();
		utsAuth.enqueue("confirm", () => ({ status: 409, body: { error: "account_mismatch" } }));
		await utsAuthPage.clickConfirm();
		await utsAuthPage.verifyDeviceError(utsAuthCopy.accountMismatch);
		await utsAuthPage.clickRetry();
		await utsAuth.verifyBody(
			"authorize",
			{ method: 0, flow: "loopback", reconnect: true },
			"A terminal confirm error should retry as a loopback reconnect",
		);
		await utsAuthPage.verifyConfirming();
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifyReconnectOffered();
	});

	test("recovers a failed profile read, then signs out an expired sign-in", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.setAuthStatus(managedStatus.signedIn);
		utsAuth.setProfileError(500);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyProfileLoadError();
		await utsAuthPage.verifySidebarProfileUnavailable();

		utsAuth.setProfile(personalProfile);
		await utsAuthPage.clickProfileRetry();
		await utsAuthPage.verifySignedIn(UTS_EMAIL);

		utsAuth.setProfileError(401);
		await utsAuth.refreshAccount();
		await utsAuthPage.verifyExpiredSignedOut();
		await utsAuthPage.verifySidebarSignOutLabel();

		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickSignOut();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("keeps a cancelled device sign-in reachable from an error panel", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		// The CLI starts the attempt but the callback never returns a result: the
		// panel keeps the attempt id and the cancel path.
		const callback = utsAuth.gate("callback");
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyWaiting(UTS_DEVICE_CODE);
		const callbackGate = await callback;
		utsAuth.setReply("callback", { body: null });
		await callbackGate.respond(200, null);
		await utsAuthPage.verifyDeviceError("Kilo did not return a sign-in result.");
		await utsAuthPage.clickCancel();
		await utsAuthPage.verifySignedOutSummary();
	});

	test("surfaces credential-store HTTP 400 reasons and recovers an inconsistent store via sign-out", async ({
		utsAuth,
		utsAuthPage,
	}) => {
		utsAuth.enqueue("authorize", () => ({
			status: 400,
			body: { name: "BadRequest", data: { reason: "store_prerequisite_absent" } },
		}));
		await utsAuthPage.clickSignIn();
		await utsAuthPage.verifyDeviceError(
			"Kilo cannot access the system credential store required for this sign-in. Update or reinstall Kilo Desktop, or sign out in Kilo CLI and try again.",
		);

		utsAuth.setAuthStatus({ state: "failed", reason: "store_inconsistent" });
		await utsAuthPage.clickCancel();
		await utsAuth.refreshAccount();
		utsAuth.setAuthStatus(managedStatus.signedOut);
		await utsAuthPage.clickSignOut();
		await utsAuthPage.verifySignedOutSummary();
	});
});
