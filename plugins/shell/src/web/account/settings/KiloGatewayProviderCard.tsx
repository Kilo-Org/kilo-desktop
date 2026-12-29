import { ArrowUpRightIcon, LogInIcon, LogOutIcon, RefreshCwIcon } from "lucide-react";

import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { ButtonSkeleton } from "@kilo-desktop/ui/components/button-skeleton";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import { SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { KILO_PROFILE_URL, resolveOrganizationAccess } from "../kilo-account";
import { useKiloAccount } from "../use-kilo-account";
import { KiloGatewayAccountLoadingState, KiloGatewayAccountPanel } from "./KiloGatewayAccountPanel";

/**
 * Kilo is the default provider path. When signed in, account and billing
 * details stay open on the card so they don't compete with the rest of the
 * provider inventory for a disclosure control. While auth loads, the card keeps
 * its real icon and title and reserves the description, the Sign in / Sign out
 * button, and — once credentials are known to exist — the account details.
 */
export function KiloGatewayProviderDisclosure() {
	const auth = useKiloAccount();
	const showDeviceAuth = auth.deviceSignIn.status !== "idle";
	const connected = auth.signedIn === true;
	const signedIn = connected && Boolean(auth.profile);
	const profileFailed = auth.signedIn === true && !auth.profile && Boolean(auth.profileError);
	const showRecovery = showDeviceAuth || profileFailed;
	const showAccountDetails = signedIn || showRecovery;
	const initialLoading = auth.isLoading && !showDeviceAuth && !auth.profile;
	const email = auth.profile?.profile.email;
	const orgAccess = resolveOrganizationAccess(auth.profile);
	return (
		<div
			className="min-w-0"
			data-qa-id="kilo-providers-row-kilo"
			data-state={initialLoading ? "loading" : showAccountDetails ? "expanded" : "summary"}
			aria-busy={initialLoading || undefined}
		>
			<SummaryCard.Row>
				<SummaryCard.Icon>
					<ProviderIcon provider="kilo" variant="color" size={18} fallbackLabel="Kilo Gateway" />
				</SummaryCard.Icon>
				<SummaryCard.Content>
					<SummaryCard.Title>Kilo Gateway</SummaryCard.Title>
					{initialLoading ? (
						<SummaryCard.Description>
							<SkeletonText className="w-48" />
						</SummaryCard.Description>
					) : (
						<SummaryCard.Description
							{...(signedIn && email ? { "data-qa-id": "kilo-account-email" } : {})}
						>
							{gatewayDescription({
								unavailableMessage: auth.connectionUnavailable
									? auth.unavailableMessage
									: undefined,
								showDeviceAuth,
								signedIn,
								profileFailed,
								expired: auth.signInExpired,
								storeErrorMessage: auth.storeError?.message,
								email,
								orgAccessStatus: orgAccess.status,
							})}
						</SummaryCard.Description>
					)}
				</SummaryCard.Content>
				<SummaryCard.Actions className="gap-2" data-qa-id="kilo-provider-header-actions">
					{initialLoading ? (
						<ButtonSkeleton>
							{connected ? (
								<LogOutIcon data-icon="inline-start" />
							) : (
								<LogInIcon data-icon="inline-start" />
							)}
							{connected ? "Sign out" : "Sign in"}
						</ButtonSkeleton>
					) : null}
					{signedIn && !initialLoading ? (
						<ExternalLink
							href={KILO_PROFILE_URL}
							onOpen={auth.openExternal}
							className={cn(
								buttonVariants({ variant: "ghost" }),
								"text-muted-foreground hover:text-foreground",
							)}
							data-qa-id="kilo-account-dashboard"
						>
							Dashboard
							<ArrowUpRightIcon data-icon="inline-end" />
						</ExternalLink>
					) : null}
					{(connected || auth.signInExpired || auth.storeError?.canSignOut) && !initialLoading ? (
						<Button
							type="button"
							variant="secondary"
							onClick={auth.signOut}
							data-qa-id="kilo-account-logout"
						>
							<LogOutIcon data-icon="inline-start" />
							Sign out
						</Button>
					) : null}
					{!signedIn &&
					!profileFailed &&
					!showDeviceAuth &&
					!initialLoading &&
					!auth.signOutError &&
					!auth.signInExpired &&
					auth.storeError &&
					!auth.storeError.canSignOut ? (
						<Button
							type="button"
							variant="secondary"
							disabled={auth.connectionUnavailable || auth.refreshing}
							onClick={auth.refresh}
							data-qa-id="kilo-provider-store-retry"
						>
							<RefreshCwIcon data-icon="inline-start" />
							{auth.refreshing ? "Retrying…" : "Retry"}
						</Button>
					) : null}
					{!signedIn &&
					!profileFailed &&
					!showDeviceAuth &&
					!initialLoading &&
					!auth.signOutError &&
					!auth.signInExpired &&
					!auth.storeError ? (
						auth.legacyAccount ? (
							<Button
								type="button"
								variant="secondary"
								disabled={auth.connectionUnavailable}
								onClick={() => auth.reconnect()}
								data-qa-id="kilo-account-reconnect"
							>
								<LogInIcon data-icon="inline-start" />
								Reconnect
							</Button>
						) : (
							<Button
								type="button"
								variant="secondary"
								disabled={auth.connectionUnavailable}
								onClick={() => auth.signIn()}
								data-qa-id="kilo-account-login"
							>
								<LogInIcon data-icon="inline-start" />
								Sign in
							</Button>
						)
					) : null}
				</SummaryCard.Actions>
			</SummaryCard.Row>

			{auth.signOutError && !initialLoading ? (
				<div
					data-qa-id="kilo-provider-signout-error"
					role="alert"
					className="border-border flex items-center justify-between gap-2 border-t px-4 py-2 text-sm"
				>
					<span data-qa-id="kilo-provider-signout-message">{auth.signOutError}</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={auth.signOut}
						data-qa-id="kilo-provider-signout-retry"
					>
						Retry
					</Button>
				</div>
			) : null}

			{initialLoading && connected ? (
				<div className="border-border-subtle border-t">
					<KiloGatewayAccountLoadingState showSignOut={false} />
				</div>
			) : null}
			{showAccountDetails ? (
				<div className="border-border-subtle border-t">
					<KiloGatewayAccountPanel showSignOut={false} />
				</div>
			) : null}
		</div>
	);
}

function gatewayDescription(input: {
	unavailableMessage: string | undefined;
	showDeviceAuth: boolean;
	signedIn: boolean;
	profileFailed: boolean;
	expired: boolean;
	storeErrorMessage: string | undefined;
	email: string | undefined;
	orgAccessStatus: "ready" | "needs_authorization" | "blocked" | "context_unavailable";
}): string {
	if (input.unavailableMessage) return input.unavailableMessage;
	if (input.showDeviceAuth) return "Finish connecting your Kilo account.";
	if (input.profileFailed) return "Your account is connected, but its profile could not be loaded.";
	if (input.signedIn) {
		const base = input.email ?? "Your Kilo account is connected.";
		if (input.orgAccessStatus === "needs_authorization") {
			return `${base} · Organization authorization required`;
		}
		if (input.orgAccessStatus === "blocked") {
			return `${base} · Organization access blocked`;
		}
		return base;
	}
	if (input.expired)
		return "Your sign-in has expired or was revoked. Sign out, then sign in again.";
	if (input.storeErrorMessage) return input.storeErrorMessage;
	return "One gateway to every model and provider";
}
