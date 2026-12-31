import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { testManifest } from "@kilo-desktop/kernel/testing";
import type { HostedPlugin } from "@kilo-desktop/kernel/testing/plugin-host";

import { AccountPanel, AiProviderPanel, Dialog } from "../../../contracts";
import { bootAccount, disposeHosts, PROFILE, SIGNED_IN, SIGNED_OUT } from "../test-harness";
import { KiloGatewayAccountPanel } from "./KiloGatewayAccountPanel";

afterEach(disposeHosts);

/** Hosts the Gateway panel outside the Kilo panels, with its own sign-out. */
const gatewayHost: HostedPlugin = {
	manifest: testManifest("acme.providers", {
		contributes: { extensions: { "kilo.shell/dialog": [{ id: "gateway", title: "Gateway" }] } },
	}),
	web: {
		register: (sdk) => {
			sdk.extensions.implement(Dialog, "gateway", () => (
				<div data-qa-id="hosted-gateway">
					<KiloGatewayAccountPanel />
				</div>
			));
		},
	},
};

const WAITING = {
	...SIGNED_OUT,
	deviceSignIn: {
		status: "waiting" as const,
		code: "ABCD-1234",
		verificationUrl: "https://app.kilo.ai/device",
		expiresAt: Date.now() + 900_000,
	},
};

/** Seconds the device panel's countdown says are left. */
function countdownSeconds(): number {
	const label =
		page.getByTestId("kilo-account-countdown").element().getAttribute("aria-label") ?? "";
	const match = /^(\d+):(\d{2}) remaining$/.exec(label);
	if (!match) throw new Error(`The device panel should show a mm:ss countdown; saw "${label}"`);
	return Number(match[1]) * 60 + Number(match[2]);
}

async function openAccountPanel(options: Parameters<typeof bootAccount>[0] = {}) {
	const app = await bootAccount(options);
	app.host.renderSlot(AccountPanel);
	return app;
}

async function openGatewayRow(options: Parameters<typeof bootAccount>[0] = {}) {
	const app = await bootAccount(options);
	app.host.renderSlot(AiProviderPanel);
	return app;
}

async function openHostedGateway(options: Parameters<typeof bootAccount>[0] = {}) {
	const app = await bootAccount({ ...options, guests: [gatewayHost] });
	app.host.renderSlot(Dialog);
	return app;
}

describe("Kilo account panel", () => {
	it("shows a signed-out Kilo row with Sign in", async () => {
		const { methods } = await openAccountPanel();

		const row = page.getByTestId("account-kilo-row");
		await expect.element(row.getByText("Not signed in.")).toBeInTheDocument();
		await page.getByTestId("account-kilo-sign-in").click();

		await vi.waitFor(() => expect(methods.signIn).toHaveBeenCalled());
	});

	it("offers a retry when a managed sign-out did not finish", async () => {
		const { methods } = await openAccountPanel({
			account: { ...SIGNED_IN, signOutError: "Sign-out didn’t finish; retry" },
		});

		await expect
			.element(page.getByTestId("account-kilo-signout-message"))
			.toHaveTextContent("Sign-out didn’t finish; retry");
		await expect.element(page.getByTestId("account-kilo-email")).toBeInTheDocument();

		await page.getByTestId("account-kilo-signout-retry").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("keeps the retry notice while signed out after a durable revocation fence", async () => {
		const { methods } = await openAccountPanel({
			account: {
				...SIGNED_OUT,
				signOutError: "Sign-out didn’t finish; retry",
			},
		});

		await expect
			.element(page.getByTestId("account-kilo-row").getByText("Not signed in."))
			.toBeInTheDocument();
		await expect
			.element(page.getByTestId("account-kilo-signout-message"))
			.toHaveTextContent("Sign-out didn’t finish; retry");
		await expect.element(page.getByTestId("account-kilo-sign-in")).not.toBeInTheDocument();
		await page.getByTestId("account-kilo-signout-retry").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("shows the bounded managed rate-limit message", async () => {
		await openAccountPanel({
			account: {
				...SIGNED_OUT,
				deviceSignIn: {
					status: "error",
					error: "Too many sign-in attempts. Try again in 42 seconds.",
				},
			},
		});

		await expect
			.element(page.getByTestId("kilo-account-device-error"))
			.toHaveTextContent("Too many sign-in attempts. Try again in 42 seconds.");
	});

	it("shows the signed-in account's balance and Kilo Pass", async () => {
		const { openExternal } = await openAccountPanel({ account: SIGNED_IN });

		await expect
			.element(page.getByTestId("account-kilo-email"))
			.toHaveTextContent("Signed in as ada@example.com");
		await expect
			.element(page.getByTestId("kilo-account-balance-value"))
			.toHaveTextContent("$12.50");
		await expect.element(page.getByTestId("kilo-account-pass-bar")).toBeInTheDocument();
		await page.getByTestId("kilo-account-top-up").click();
		await vi.waitFor(() =>
			expect(openExternal).toHaveBeenCalledWith(
				{ url: "https://app.kilo.ai/credits" },
				expect.anything(),
			),
		);
	});

	it("says the account needs the Kilo server when the desktop app can't reach it", async () => {
		await openAccountPanel({ account: { ...SIGNED_OUT, connection: "unavailable" } });

		await expect
			.element(page.getByTestId("account-kilo-status"))
			.toHaveTextContent("Unavailable while the Kilo server isn't running.");
		await expect.element(page.getByTestId("account-kilo-sign-in")).toBeDisabled();
	});

	it("says the account is only available in the desktop app in a browser", async () => {
		await openAccountPanel({
			desktop: false,
			account: { ...SIGNED_OUT, connection: "unavailable" },
		});

		await expect
			.element(page.getByTestId("account-kilo-status"))
			.toHaveTextContent("Available in the desktop app.");
		await expect.element(page.getByTestId("account-kilo-sign-in")).toBeDisabled();
	});

	it("shows the device code to enter in the browser, with copy and cancel", async () => {
		const { methods, writeText, openExternal } = await openAccountPanel({ account: WAITING });

		await expect
			.element(page.getByTestId("kilo-account-device-code"))
			.toHaveTextContent("ABCD-1234");
		await page.getByTestId("kilo-account-copy-code").click();
		await vi.waitFor(() =>
			expect(writeText).toHaveBeenCalledWith({ text: "ABCD-1234" }, expect.anything()),
		);
		await page.getByTestId("kilo-account-copy-url").click();
		await vi.waitFor(() =>
			expect(writeText).toHaveBeenCalledWith(
				{ text: "https://app.kilo.ai/device" },
				expect.anything(),
			),
		);
		await page.getByTestId("kilo-account-open-browser").click();
		await vi.waitFor(() =>
			expect(openExternal).toHaveBeenCalledWith(
				{ url: "https://app.kilo.ai/device" },
				expect.anything(),
			),
		);
		await page.getByTestId("kilo-account-cancel").click();
		await vi.waitFor(() => expect(methods.cancelSignIn).toHaveBeenCalled());
	});

	it("hides the confirmation code box during browser loopback sign-in", async () => {
		const { methods, writeText, openExternal } = await openAccountPanel({
			account: {
				...SIGNED_OUT,
				deviceSignIn: {
					status: "waiting",
					verificationUrl: "https://uts.kilo.ai/authorize?response_type=code&client_id=kilo-cli",
				},
			},
		});

		await expect.element(page.getByTestId("kilo-account-device-code")).not.toBeInTheDocument();
		await expect.element(page.getByTestId("kilo-account-copy-code")).not.toBeInTheDocument();
		await page.getByTestId("kilo-account-copy-url").click();
		await vi.waitFor(() =>
			expect(writeText).toHaveBeenCalledWith(
				{ text: "https://uts.kilo.ai/authorize?response_type=code&client_id=kilo-cli" },
				expect.anything(),
			),
		);
		await page.getByTestId("kilo-account-open-browser").click();
		await vi.waitFor(() =>
			expect(openExternal).toHaveBeenCalledWith(
				{ url: "https://uts.kilo.ai/authorize?response_type=code&client_id=kilo-cli" },
				expect.anything(),
			),
		);
		await page.getByTestId("kilo-account-cancel").click();
		await vi.waitFor(() => expect(methods.cancelSignIn).toHaveBeenCalled());
	});

	it("continues the device deadline after the panel remounts", async () => {
		const deadline = Date.now() + 90_000;
		const app = await bootAccount({
			account: {
				...SIGNED_OUT,
				deviceSignIn: {
					status: "waiting",
					code: "ABCD-1234",
					verificationUrl: "https://app.kilo.ai/device",
					expiresAt: deadline,
				},
			},
		});
		const panel = app.host.renderSlot(AccountPanel);

		await expect.element(page.getByTestId("kilo-account-countdown")).toBeVisible();
		const before = countdownSeconds();
		expect(before).toBeGreaterThan(80);
		expect(before).toBeLessThanOrEqual(90);

		// Leaving Account settings and returning remounts the panel after 31 s.
		// With the CLI's absolute deadline it shows 31 s less, never the full
		// interval again — a mounted duration would restart at `before`.
		panel.unmount();
		const clock = vi.spyOn(Date, "now");
		try {
			clock.mockReturnValue(deadline - (before - 31) * 1_000);
			app.host.renderSlot(AccountPanel);
			await vi.waitFor(() => expect(countdownSeconds()).toBe(before - 31));
		} finally {
			clock.mockRestore();
		}
	});

	it("shows the current countdown on the first frame after transitioning from initiating to waiting", async () => {
		const t0 = 1_700_000_000_000;
		const clock = vi.spyOn(Date, "now");
		try {
			clock.mockReturnValue(t0);
			const { setAccount } = await openAccountPanel({
				account: { ...SIGNED_OUT, deviceSignIn: { status: "initiating" } },
			});
			await expect
				.element(page.getByTestId("kilo-account-device-auth"))
				.toHaveAttribute("data-state", "initiating");

			clock.mockReturnValue(t0 + 20_000);
			setAccount({
				...SIGNED_OUT,
				deviceSignIn: {
					status: "waiting",
					code: "ABCD-1234",
					verificationUrl: "https://app.kilo.ai/device",
					expiresAt: t0 + 20_000 + 60_000,
				},
			});
			await expect.element(page.getByTestId("kilo-account-countdown")).toBeVisible();
			expect(countdownSeconds()).toBe(60);
		} finally {
			clock.mockRestore();
		}
	});

	it("shows sign-in starting and finishing", async () => {
		const { setAccount, methods } = await openAccountPanel({
			account: { ...SIGNED_OUT, deviceSignIn: { status: "initiating" } },
		});
		await expect.element(page.getByTestId("kilo-account-device-auth")).toBeInTheDocument();
		await page.getByTestId("kilo-account-cancel").click();
		await vi.waitFor(() => expect(methods.cancelSignIn).toHaveBeenCalled());

		setAccount({ ...SIGNED_OUT, deviceSignIn: { status: "finishing" } });
		await expect
			.element(page.getByTestId("kilo-account-device-auth"))
			.toHaveAttribute("data-state", "finishing");
		await expect.element(page.getByTestId("kilo-account-device-code")).not.toBeInTheDocument();
	});

	it("explains a failed sign-in and offers to try again", async () => {
		const { methods } = await openAccountPanel({
			account: { ...SIGNED_OUT, deviceSignIn: { status: "error", error: "The code expired." } },
		});

		await expect.element(page.getByText("The code expired.")).toBeVisible();
		await page.getByTestId("kilo-account-retry").click();
		await vi.waitFor(() => expect(methods.signIn).toHaveBeenCalled());
	});

	it("offers retry and sign-out when the profile can't be loaded", async () => {
		const { methods } = await openAccountPanel({
			account: { ...SIGNED_OUT, signedIn: true, profileError: "Kilo API unavailable" },
		});

		await expect.element(page.getByText("Kilo API unavailable")).toBeVisible();
		await page.getByTestId("kilo-account-profile-retry").click();
		await vi.waitFor(() => expect(methods.refresh).toHaveBeenCalled());
		await page.getByTestId("account-kilo-sign-out").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("does not upsell Kilo Pass when the CLI omits subscription state", async () => {
		await openAccountPanel({
			account: { ...SIGNED_IN, profile: { ...PROFILE, kiloPass: null } },
		});

		await expect.element(page.getByTestId("kilo-account-balance")).toBeInTheDocument();
		await expect.element(page.getByTestId("kilo-account-get-pass")).not.toBeInTheDocument();
	});

	it("offers reconnect for a pre-UTS Kilo sign-in", async () => {
		const { methods } = await openAccountPanel({
			account: { ...SIGNED_OUT, legacyAccount: true },
		});

		await expect.element(page.getByTestId("account-kilo-reconnect")).toBeInTheDocument();
		await expect.element(page.getByTestId("account-kilo-sign-in")).not.toBeInTheDocument();
		await page.getByTestId("account-kilo-reconnect").click();
		await vi.waitFor(() => expect(methods.reconnect).toHaveBeenCalled());
	});

	it("offers sign-out for an inactive grant", async () => {
		const { methods } = await openAccountPanel({
			account: { ...SIGNED_OUT, signInExpired: true },
		});

		await page.getByTestId("account-kilo-sign-out").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
		await expect.element(page.getByTestId("account-kilo-sign-in")).not.toBeInTheDocument();
	});

	it("confirms the held managed account", async () => {
		const { methods } = await openAccountPanel({
			account: {
				...SIGNED_OUT,
				deviceSignIn: {
					status: "confirming",
					attemptID: "attempt-1",
					account: { email: "ada@example.com", name: "Ada Lovelace" },
				},
			},
		});

		await expect.element(page.getByText("ada@example.com", { exact: false })).toBeVisible();
		await page.getByTestId("kilo-account-confirm").click();
		await vi.waitFor(() =>
			expect(methods.confirmSignIn).toHaveBeenCalledWith(
				{ attemptID: "attempt-1" },
				expect.anything(),
			),
		);
	});

	it("leaves Kilo Pass out for an organization account", async () => {
		await openAccountPanel({
			account: { ...SIGNED_IN, profile: { ...PROFILE, currentOrgId: "org-1" } },
		});

		await expect.element(page.getByTestId("kilo-account-balance")).toBeInTheDocument();
		await expect.element(page.getByTestId("kilo-account-get-pass")).not.toBeInTheDocument();
		await expect.element(page.getByTestId("kilo-account-pass-bar")).not.toBeInTheDocument();
	});

	it("refreshes the balance on request", async () => {
		const { methods } = await openAccountPanel({ account: SIGNED_IN });

		await page.getByTestId("kilo-account-refresh").click();

		await vi.waitFor(() => expect(methods.refresh).toHaveBeenCalled());
	});

	it("holds the Kilo row in a loading state until the account is known", async () => {
		const { setAccount } = await openAccountPanel({
			account: { ...SIGNED_OUT, connection: "pending", signedIn: null },
		});

		await expect
			.element(page.getByTestId("account-kilo-row"))
			.toHaveAttribute("data-state", "loading");
		// Signed in, profile on its way: the account details are reserved too.
		setAccount({ ...SIGNED_OUT, signedIn: true });
		await expect
			.element(page.getByTestId("kilo-account-settings"))
			.toHaveAttribute("data-state", "loading");
	});
});

describe("Kilo Gateway panel hosted elsewhere", () => {
	const gateway = () => page.getByTestId("hosted-gateway");

	it("invites signing in when signed out", async () => {
		const { methods } = await openHostedGateway();

		await gateway().getByTestId("kilo-account-login").click();

		await vi.waitFor(() => expect(methods.signIn).toHaveBeenCalled());
	});

	it("says Kilo needs the desktop app when the server can't be reached", async () => {
		await openHostedGateway({ account: { ...SIGNED_OUT, connection: "unavailable" } });

		await expect.element(gateway().getByTestId("kilo-account-unavailable")).toBeInTheDocument();
	});

	it("holds its place while the account loads", async () => {
		await openHostedGateway({ account: { ...SIGNED_OUT, connection: "pending", signedIn: null } });

		await expect
			.element(gateway().getByTestId("kilo-account-settings"))
			.toHaveAttribute("data-state", "loading");
	});

	it("signs out from the panel", async () => {
		const { methods } = await openHostedGateway({ account: SIGNED_IN });

		await gateway().getByTestId("kilo-account-logout").click();

		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("signs out from a profile that can't be loaded", async () => {
		const { methods } = await openHostedGateway({
			account: { ...SIGNED_OUT, signedIn: true, profileError: "Down" },
		});

		await gateway().getByTestId("kilo-account-logout").click();

		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("gives expired precedence over reconnect in the sign-in card copy and button", async () => {
		const { methods } = await openHostedGateway({
			account: { ...SIGNED_OUT, signInExpired: true, legacyAccount: true },
		});

		await expect
			.element(gateway().getByText("Your Kilo sign-in has expired or was revoked"))
			.toBeVisible();
		await expect
			.element(gateway().getByText("Reconnect your Kilo account"))
			.not.toBeInTheDocument();
		await gateway().getByTestId("kilo-account-sign-out").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});
});

describe("Kilo Gateway AI provider panel", () => {
	const row = () => page.getByTestId("kilo-providers-row-kilo");

	it("summarises the gateway with Sign in when signed out", async () => {
		const { methods } = await openGatewayRow();

		await expect.element(row()).toHaveAttribute("data-state", "summary");
		await row().getByTestId("kilo-account-login").click();
		await vi.waitFor(() => expect(methods.signIn).toHaveBeenCalled());
	});

	it("opens the account details with Sign out in the row header when signed in", async () => {
		const { methods } = await openGatewayRow({ account: SIGNED_IN });

		await expect.element(row()).toHaveAttribute("data-state", "expanded");
		await expect
			.element(row().getByTestId("kilo-account-email"))
			.toHaveTextContent("ada@example.com");
		await expect.element(row().getByTestId("kilo-account-balance-value")).toBeInTheDocument();
		const header = row().getByTestId("kilo-provider-header-actions");
		await expect.element(row().getByTestId("kilo-account-login")).not.toBeInTheDocument();
		await header.getByTestId("kilo-account-logout").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("describes where sign-in stands", async () => {
		const { setAccount } = await openGatewayRow({
			account: { ...SIGNED_OUT, connection: "unavailable" },
		});
		const description = () => row().element().textContent ?? "";

		await vi.waitFor(() =>
			expect(description()).toContain("Unavailable while the Kilo server isn't running."),
		);
		setAccount({ ...SIGNED_OUT, deviceSignIn: { status: "waiting", code: "X" } });
		await vi.waitFor(() => expect(description()).toContain("Finish connecting your Kilo account."));
		setAccount({ ...SIGNED_OUT, signedIn: true, profileError: "Down" });
		await vi.waitFor(() => expect(description()).toContain("its profile could not be loaded"));
	});

	it("holds its shape while the account loads", async () => {
		const { setAccount } = await openGatewayRow({
			account: { ...SIGNED_OUT, connection: "pending", signedIn: null },
		});

		await expect.element(row()).toHaveAttribute("data-state", "loading");
		setAccount({ ...SIGNED_OUT, signedIn: true });
		await expect
			.element(row().getByTestId("kilo-account-settings"))
			.toHaveAttribute("data-state", "loading");
	});

	it("signs out an inactive grant without offering a dead Sign in", async () => {
		const { methods } = await openGatewayRow({
			account: { ...SIGNED_OUT, signInExpired: true },
		});

		const header = row().getByTestId("kilo-provider-header-actions");
		await expect.element(header.getByTestId("kilo-account-logout")).toBeInTheDocument();
		await expect.element(row().getByTestId("kilo-account-login")).not.toBeInTheDocument();
		await vi.waitFor(() =>
			expect(row().element().textContent ?? "").toContain(
				"Your sign-in has expired or was revoked. Sign out, then sign in again.",
			),
		);
		await header.getByTestId("kilo-account-logout").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("retries a sign-out that did not finish without offering Sign in", async () => {
		const { methods } = await openGatewayRow({
			account: { ...SIGNED_OUT, signOutError: "Sign-out didn’t finish; retry" },
		});

		await expect.element(row().getByTestId("kilo-account-login")).not.toBeInTheDocument();
		await expect
			.element(row().getByTestId("kilo-provider-signout-message"))
			.toHaveTextContent("Sign-out didn’t finish; retry");
		await row().getByTestId("kilo-provider-signout-retry").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("reconnects a pre-UTS Kilo sign-in instead of offering Sign in", async () => {
		const { methods } = await openGatewayRow({
			account: { ...SIGNED_OUT, legacyAccount: true },
		});

		await expect.element(row().getByTestId("kilo-account-reconnect")).toBeInTheDocument();
		await expect.element(row().getByTestId("kilo-account-login")).not.toBeInTheDocument();
		await row().getByTestId("kilo-account-reconnect").click();
		await vi.waitFor(() => expect(methods.reconnect).toHaveBeenCalled());
	});

	it("offers Sign out to reset an inconsistent credential store without showing Sign in", async () => {
		const { methods } = await openGatewayRow({
			account: {
				...SIGNED_OUT,
				storeError: {
					reason: "store_inconsistent",
					message:
						"Your saved Kilo credentials are incomplete or damaged. Sign out to reset them, then sign in again.",
					canSignOut: true,
				},
			},
		});

		const header = row().getByTestId("kilo-provider-header-actions");
		await expect.element(header.getByTestId("kilo-account-logout")).toBeInTheDocument();
		await expect.element(row().getByTestId("kilo-account-login")).not.toBeInTheDocument();
		await vi.waitFor(() =>
			expect(row().element().textContent ?? "").toContain(
				"Your saved Kilo credentials are incomplete or damaged.",
			),
		);
		await header.getByTestId("kilo-account-logout").click();
		await vi.waitFor(() => expect(methods.signOut).toHaveBeenCalled());
	});

	it("surfaces a non-signout credential store error with Retry instead of Sign in", async () => {
		const { methods } = await openGatewayRow({
			account: {
				...SIGNED_OUT,
				storeError: {
					reason: "store_prerequisite_absent",
					message:
						"Kilo cannot access the system credential store required for this sign-in. Update or reinstall Kilo Desktop, or sign out in Kilo CLI and try again.",
					canSignOut: false,
				},
			},
		});

		const header = row().getByTestId("kilo-provider-header-actions");
		await expect.element(header.getByTestId("kilo-provider-store-retry")).toBeInTheDocument();
		await expect.element(row().getByTestId("kilo-account-login")).not.toBeInTheDocument();
		await header.getByTestId("kilo-provider-store-retry").click();
		await vi.waitFor(() => expect(methods.refresh).toHaveBeenCalled());
	});
});

describe("organization selection and required authorization", () => {
	const personalDisabledProfile = {
		profile: {
			email: "gjennings@kilocode.ai",
			name: "Greg Jennings",
			organizations: [{ id: "org-kilo", name: "Kilo", role: "member" }],
			hasPersonalAccount: false,
		},
		balance: null,
		kiloPass: null,
		currentOrgId: null,
		policyOrganization: true as const,
		clientContext: {
			status: "available" as const,
			organizations: [{ id: "org-kilo", managed: true }],
			hasPersonalAccount: false,
			lockedOrganizationId: null,
		},
	};

	it("prompts to authorize a required organization and triggers selectOrganization", async () => {
		const { methods } = await openAccountPanel({
			account: { ...SIGNED_IN, profile: personalDisabledProfile },
		});

		await expect.element(page.getByTestId("kilo-account-org-required")).toBeVisible();
		await expect
			.element(page.getByTestId("account-kilo-email"))
			.toHaveTextContent(
				"Signed in as gjennings@kilocode.ai · Organization authorization required",
			);
		await page.getByTestId("kilo-account-org-authorize").click();
		await vi.waitFor(() =>
			expect(methods.selectOrganization).toHaveBeenCalledWith(
				{ organizationId: "org-kilo" },
				expect.anything(),
			),
		);
	});

	it("shows organization device approval controls and cancels on click", async () => {
		const { methods, openExternal, writeText } = await openAccountPanel({
			account: {
				...SIGNED_IN,
				profile: personalDisabledProfile,
				organizationSwitch: {
					status: "waiting",
					kind: "device",
					organizationId: "org-kilo",
					organizationName: "Kilo",
					attemptID: "org-att-1",
					verificationUrl: "https://uts.kiloapps.io/device#user_code=KILO-9876",
					code: "KILO-9876",
					expiresAt: Date.now() + 300_000,
				},
			},
		});

		await expect
			.element(page.getByTestId("kilo-account-org-device-code"))
			.toHaveTextContent("KILO-9876");
		await page.getByTestId("kilo-account-org-copy-code").click();
		await vi.waitFor(() =>
			expect(writeText).toHaveBeenCalledWith({ text: "KILO-9876" }, expect.anything()),
		);
		await page.getByTestId("kilo-account-org-open-browser").click();
		await vi.waitFor(() =>
			expect(openExternal).toHaveBeenCalledWith(
				{ url: "https://uts.kiloapps.io/device#user_code=KILO-9876" },
				expect.anything(),
			),
		);
		await page.getByTestId("kilo-account-org-cancel").click();
		await vi.waitFor(() => expect(methods.cancelOrganizationSwitch).toHaveBeenCalled());
	});

	it("renders retryable and non-retryable organization switch errors", async () => {
		const { methods, setAccount } = await openAccountPanel({
			account: {
				...SIGNED_IN,
				profile: PROFILE,
				organizationSwitch: {
					status: "error",
					organizationId: "org-1",
					organizationName: "Analytical Engines",
					error: "Temporary failure.",
					retryable: true,
				},
			},
		});

		await expect
			.element(page.getByTestId("kilo-account-org-error-message"))
			.toHaveTextContent("Temporary failure.");
		await page.getByTestId("kilo-account-org-retry").click();
		await vi.waitFor(() =>
			expect(methods.selectOrganization).toHaveBeenCalledWith(
				{ organizationId: "org-1" },
				expect.anything(),
			),
		);

		setAccount({
			...SIGNED_IN,
			profile: PROFILE,
			organizationSwitch: {
				status: "error",
				organizationId: "org-1",
				error: "Account is locked.",
				retryable: false,
			},
		});
		await expect.element(page.getByTestId("kilo-account-org-retry")).not.toBeInTheDocument();
		await page.getByTestId("kilo-account-org-dismiss").click();
		await vi.waitFor(() => expect(methods.dismissOrganizationError).toHaveBeenCalled());
	});

	it("restricts locked multi-org accounts to the locked org and matches currentOrgId case-insensitively", async () => {
		await openAccountPanel({
			account: {
				...SIGNED_IN,
				profile: {
					...PROFILE,
					currentOrgId: "ORG-1",
					profile: {
						...PROFILE.profile,
						organizations: [
							{ id: "org-1", name: "Analytical Engines", role: "owner" },
							{ id: "org-2", name: "Other Org", role: "member" },
						],
						hasPersonalAccount: false,
					},
					clientContext: {
						status: "available",
						organizations: [
							{ id: "org-1", managed: true },
							{ id: "org-2", managed: false },
						],
						hasPersonalAccount: false,
						lockedOrganizationId: "org-1",
						lockedOrganization: { name: "Analytical Engines", status: "available" },
					},
				},
			},
		});

		const selector = page.getByTestId("kilo-account-org");
		await expect.element(selector).toBeVisible();
		await expect.element(selector.getByText("Analytical Engines")).toBeVisible();
		await expect.element(selector).toBeDisabled();
	});
});
