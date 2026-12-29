import type { ReactNode } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { KiloAccount } from "@kilo-desktop/plugin-core/contracts";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { Button } from "@kilo-desktop/ui/components/button";

/** kilo.shell's settings section for the Kilo account. */
const ACCOUNT_SETTINGS_SECTION = "kilo.shell/account";

/**
 * Page-level gate for a Kilo-gated page (origin's `KiloAuthGate`): a
 * full-page sign-in surface in place of the page until the person is signed
 * in to Kilo, and the page's own loading state while that is not yet known.
 * Without kilo.core's account there is no sign-in to wait for, so the page shows.
 */
export function KiloSignInGate({
	featureName,
	pendingFallback = null,
	keepMountedWhenFenced = false,
	children,
}: {
	/** Shown in the sign-in prompt. */
	readonly featureName: string;
	/** Rendered until sign-in is known — pass the page's loading skeleton. */
	readonly pendingFallback?: ReactNode;
	/** Keep `children` mounted (hidden and inert) while a signed-in sign-out fence holds, e.g. to preserve an active save channel. */
	readonly keepMountedWhenFenced?: boolean;
	readonly children: ReactNode;
}) {
	const account = useDomainObject(KiloAccount);
	const navigation = useDomainObject(Navigation);
	const signedIn = useDomainObjectState(KiloAccount, (state) => state.signedIn);
	const connection = useDomainObjectState(KiloAccount, (state) => state.connection);
	const legacyAccount = useDomainObjectState(KiloAccount, (state) => state.legacyAccount) ?? false;
	const signInExpired = useDomainObjectState(KiloAccount, (state) => state.signInExpired) ?? false;
	const signOutError = useDomainObjectState(KiloAccount, (state) => state.signOutError);
	const storeError = useDomainObjectState(KiloAccount, (state) => state.storeError);
	const deviceStatus =
		useDomainObjectState(KiloAccount, (state) => state.deviceSignIn.status) ?? "idle";

	if (!account) return children;

	const gated = !signedIn || Boolean(signOutError);
	const active = deviceStatus !== "idle";
	const action = () => {
		void navigation?.methods
			.openSettings({ section: ACCOUNT_SETTINGS_SECTION })
			.catch(() => undefined);
		if (signOutError || signInExpired || storeError?.canSignOut) {
			void account.methods.signOut(undefined).catch(() => undefined);
		} else if (storeError) {
			void account.methods.refresh(undefined).catch(() => undefined);
		} else if (active) {
			// The device flow already runs in Account settings, so the button only
			// brings that surface forward instead of starting a second sign-in.
			return;
		} else if (legacyAccount) {
			void account.methods.reconnect(undefined).catch(() => undefined);
		} else {
			void account.methods.signIn(undefined).catch(() => undefined);
		}
	};
	const label = signOutError
		? "Retry sign out"
		: signInExpired || storeError?.canSignOut
			? "Sign out"
			: storeError
				? "Open Account settings"
				: active
					? "Continue in Account settings"
					: legacyAccount
						? "Reconnect Kilo"
						: "Sign in";
	const description = signOutError
		? `${featureName} needs you to finish signing out of Kilo.`
		: signInExpired
			? `${featureName} needs a fresh Kilo sign-in. Sign out, then connect again.`
			: storeError
				? storeError.message
				: active
					? `${featureName} needs you to finish connecting Kilo in Account settings.`
					: legacyAccount
						? `${featureName} requires reconnecting your previous Kilo sign-in.`
						: `${featureName} requires a Kilo account. Sign in to continue.`;

	// Unknown while the Kilo server is still being reached; an unreachable one
	// shows the sign-in surface rather than waiting forever.
	if ((signedIn === null || signedIn === undefined) && connection !== "unavailable") {
		return (
			<div className="contents" aria-busy="true" data-qa-id="kilo-auth-gate-pending">
				{pendingFallback}
			</div>
		);
	}

	// Keep `children` at the same element path across unfenced <-> fenced transitions
	// so an already-open notebook keeps its live iframe and save MessagePort intact.
	const keepMounted = Boolean(keepMountedWhenFenced && signOutError);
	const showChildren = !gated || keepMounted;
	return (
		<>
			{gated ? (
				<div
					className="flex flex-1 items-center justify-center p-8"
					data-qa-id="kilo-auth-gate-signin"
				>
					<div className="flex max-w-sm flex-col items-center gap-4 text-center">
						<h2 className="text-base font-semibold">Sign in to Kilo</h2>
						<p className="text-muted-foreground text-sm">{description}</p>
						<Button
							type="button"
							data-qa-id="kilo-auth-gate-sign-in-button"
							disabled={connection !== "connected"}
							onClick={action}
						>
							{label}
						</Button>
					</div>
				</div>
			) : null}
			{showChildren ? (
				<div
					className={gated ? "hidden" : "contents"}
					aria-hidden={gated || undefined}
					inert={gated || undefined}
				>
					{children}
				</div>
			) : null}
		</>
	);
}
