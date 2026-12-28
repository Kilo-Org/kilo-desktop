import type { ElectronApplication } from "playwright";

import { AccountPage } from "../../pages/shell/account-page.js";
import { AiProvidersPage } from "../../pages/shell/ai-providers-page.js";
import { OnboardingPage } from "../../pages/shell/onboarding-page.js";
import { UtsAuthPage } from "../../pages/shell/uts-auth-page.js";
import { UTS_AUTH_LAUNCH_ENV, UTS_ONBOARDING_LAUNCH_ENV } from "../../testdata/uts-auth.js";
import { UtsAuthStub } from "../../utils/uts-auth-stub.js";
import { test as shellTest } from "../shell.js";

/**
 * One stub per test: it answers the app's managed auth wire, resets both sides
 * to a signed-out account, and records browser and clipboard hand-offs.
 */
async function startUtsAuthStub(electronApp: ElectronApplication): Promise<UtsAuthStub> {
	const stub = await UtsAuthStub.start();
	try {
		await stub.attach(electronApp);
		await stub.reset();
		await stub.cancelSignIn();
		await stub.cancelOrganizationSwitch();
		await stub.refreshAccount();
		await stub.reset();
	} catch (error) {
		// A half-started stub must not keep its loopback port or bridge alive.
		await stub.close().catch(() => undefined);
		throw error;
	}
	return stub;
}

/** Leaves the app signed out and stops routing its account reads to the stub. */
async function stopUtsAuthStub(stub: UtsAuthStub): Promise<void> {
	try {
		await stub.reset();
		await stub.cancelSignIn();
		await stub.cancelOrganizationSwitch();
		await stub.refreshAccount().catch(() => undefined);
	} finally {
		// Closing always runs: it also detaches the Electron main bridge, even when
		// a teardown RPC failed against an app that is already gone.
		await stub.close();
	}
}

/** Settings → Account flows, with the Kilo Gateway card and the sidebar dock. */
export const test = shellTest.extend<{
	utsAuth: UtsAuthStub;
	utsAuthPage: UtsAuthPage;
	accountPage: AccountPage;
	aiProvidersPage: AiProvidersPage;
}>({
	// The managed wire replaces the Kilo CLI's own account answers, so this app
	// owns that state; a worker of its own keeps the restart specs out of it.
	appIsolationKey: "uts-auth",
	appLaunchEnv: UTS_AUTH_LAUNCH_ENV,
	utsAuth: [
		async ({ electronApp }, use) => {
			const stub = await startUtsAuthStub(electronApp);
			await use(stub);
			await stopUtsAuthStub(stub);
		},
		{ auto: true },
	],
	utsAuthPage: async ({ electronApp }, use) => {
		await use(new UtsAuthPage(electronApp));
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	accountPage: async ({}, use) => {
		await use(new AccountPage());
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	aiProvidersPage: async ({}, use) => {
		await use(new AiProvidersPage());
	},
});

/** First-run onboarding's sign-in step, on a fresh profile with no accepted terms. */
export const onboardingTest = shellTest.extend<{
	utsAuth: UtsAuthStub;
	utsAuthPage: UtsAuthPage;
	onboardingPage: OnboardingPage;
}>({
	// A fresh profile that shows onboarding: nothing accepted, nothing skipped.
	appIsolationKey: "uts-auth-onboarding",
	appLaunchEnv: UTS_ONBOARDING_LAUNCH_ENV,
	utsAuth: [
		async ({ electronApp }, use) => {
			const stub = await startUtsAuthStub(electronApp);
			await use(stub);
			await stopUtsAuthStub(stub);
		},
		{ auto: true },
	],
	utsAuthPage: async ({ electronApp }, use) => {
		await use(new UtsAuthPage(electronApp));
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	onboardingPage: async ({}, use) => {
		await use(new OnboardingPage());
	},
});

export const { expect } = test;
