import { ArrowUpRightIcon, LogInIcon, LogOutIcon } from "lucide-react";

import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { ButtonSkeleton } from "@kilo-desktop/ui/components/button-skeleton";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { FieldContent, FieldLegend, FieldSet } from "@kilo-desktop/ui/components/field";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import { useSettingsTarget } from "@kilo-desktop/ui/components/settings-page-header";
import { SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { KILO_PROFILE_URL } from "../kilo-account";
import { useKiloAccount } from "../use-kilo-account";
import { KiloGatewayAccountLoadingState, KiloGatewayAccountPanel } from "./KiloGatewayAccountPanel";

/**
 * The Kilo panel in Settings → Account, contributed to
 * `kilo.shell/account-panel`: an identity card (Kilo sign-in status, Dashboard,
 * Sign in/out) followed by a separate Billing & team card once signed in. State
 * comes from kilo.core's account domain object.
 */
export function KiloAccountPanel() {
	const auth = useKiloAccount();
	const showDeviceAuth = auth.deviceSignIn.status !== "idle";
	const connected = auth.signedIn === true;
	const signedIn = connected && Boolean(auth.profile);
	const profileFailed = connected && !auth.profile && Boolean(auth.profileError);
	const initialLoading = auth.isLoading && !showDeviceAuth && !auth.profile;
	const showInlineRecovery = showDeviceAuth || profileFailed;
	const showAccountDetails = signedIn || showInlineRecovery;
	const email = auth.profile?.profile.email;

	const target = useSettingsTarget("kilo.shell/kilo-account");
	if (initialLoading) return <KiloRowLoading connected={connected} />;

	return (
		<div
			{...target}
			className="flex min-w-0 flex-col gap-6"
			data-qa-id="account-kilo-row"
			data-state={showAccountDetails ? "expanded" : "summary"}
		>
			<div className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Icon>
						<ProviderIcon provider="kilo" variant="color" size={18} fallbackLabel="Kilo" />
					</SummaryCard.Icon>
					<SummaryCard.Content>
						<SummaryCard.Title data-qa-id="account-kilo-title">Kilo</SummaryCard.Title>
						<SummaryCard.Description
							{...(signedIn && email
								? { "data-qa-id": "account-kilo-email" }
								: { "data-qa-id": "account-kilo-status" })}
						>
							{kiloDescription({
								unavailableMessage: auth.connectionUnavailable
									? auth.unavailableMessage
									: undefined,
								showDeviceAuth,
								signedIn,
								profileFailed,
								expired: auth.signInExpired,
								email,
							})}
						</SummaryCard.Description>
					</SummaryCard.Content>
					<SummaryCard.Actions className="gap-2" data-qa-id="account-kilo-actions">
						{signedIn ? (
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
						{/* Sign-out stays available whenever credentials exist, even when
						    the profile fetch failed — otherwise that state is unrecoverable
						    from this page. */}
						{auth.signedIn === true ? (
							<Button
								type="button"
								variant="secondary"
								onClick={auth.signOut}
								data-qa-id="account-kilo-sign-out"
							>
								<LogOutIcon data-icon="inline-start" />
								Sign out
							</Button>
						) : null}
						{!signedIn && !profileFailed && !showDeviceAuth && !auth.signOutError ? (
							<Button
								type="button"
								variant="secondary"
								disabled={auth.connectionUnavailable}
								onClick={() => auth.signIn()}
								data-qa-id="account-kilo-sign-in"
							>
								<LogInIcon data-icon="inline-start" />
								Sign in
							</Button>
						) : null}
					</SummaryCard.Actions>
				</SummaryCard.Row>

				{auth.signOutError ? (
					<div
						data-qa-id="account-kilo-signout-error"
						role="alert"
						className="border-border-subtle flex items-center justify-between gap-2 border-t px-4 py-2.5 text-sm"
					>
						<span data-qa-id="account-kilo-signout-message">{auth.signOutError}</span>
						<Button
							type="button"
							variant="secondary"
							onClick={auth.signOut}
							data-qa-id="account-kilo-signout-retry"
						>
							Retry
						</Button>
					</div>
				) : null}

				{showInlineRecovery ? (
					<div className="border-border-subtle border-t">
						<KiloGatewayAccountPanel showSignOut={false} showDashboard={false} />
					</div>
				) : null}
			</div>

			{signedIn && !showInlineRecovery ? (
				<FieldSet className="min-w-0 gap-2.5" aria-labelledby="account-billing-heading">
					<FieldContent className="px-4">
						<FieldLegend id="account-billing-heading" variant="label" className="mb-0">
							Billing &amp; team
						</FieldLegend>
					</FieldContent>
					<div className={SUMMARY_CARD_SURFACE}>
						<KiloGatewayAccountPanel showSignOut={false} showDashboard={false} />
					</div>
				</FieldSet>
			) : null}
		</div>
	);
}

function kiloDescription(input: {
	unavailableMessage: string | undefined;
	showDeviceAuth: boolean;
	signedIn: boolean;
	profileFailed: boolean;
	expired: boolean;
	email: string | undefined;
}): string {
	if (input.unavailableMessage) return input.unavailableMessage;
	if (input.showDeviceAuth) return "Finish connecting your Kilo account.";
	if (input.profileFailed) return "Your account is connected, but its profile could not be loaded.";
	if (input.signedIn) return `Signed in as ${input.email ?? "your Kilo account"}`;
	if (input.expired) return "Your sign-in has expired or was revoked. Sign in again.";
	return "Not signed in.";
}

/**
 * Mirrors `KiloAccountPanel` while auth loads. Once credentials are known to
 * exist, the account details panel is reserved too, so a slow profile fetch
 * doesn't pop ~200px of balance/actions in under the row.
 */
function KiloRowLoading({ connected }: { connected: boolean }) {
	return (
		<div
			className="flex min-w-0 flex-col gap-6"
			data-qa-id="account-kilo-row"
			data-state="loading"
			aria-busy="true"
		>
			<div className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Icon>
						<ProviderIcon provider="kilo" variant="color" size={18} fallbackLabel="Kilo" />
					</SummaryCard.Icon>
					<SummaryCard.Content>
						<SummaryCard.Title data-qa-id="account-kilo-title">Kilo</SummaryCard.Title>
						<SummaryCard.Description>
							<SkeletonText className="w-40" />
						</SummaryCard.Description>
					</SummaryCard.Content>
					<SummaryCard.Actions className="gap-2">
						{connected ? (
							<ButtonSkeleton>
								Dashboard
								<ArrowUpRightIcon data-icon="inline-end" />
							</ButtonSkeleton>
						) : null}
						<AccountActionSkeleton signedIn={connected} />
					</SummaryCard.Actions>
				</SummaryCard.Row>
			</div>
			{connected ? (
				<FieldSet className="min-w-0 gap-2.5" aria-labelledby="account-billing-heading">
					<FieldContent className="px-4">
						<FieldLegend id="account-billing-heading" variant="label" className="mb-0">
							Billing &amp; team
						</FieldLegend>
					</FieldContent>
					<div className={SUMMARY_CARD_SURFACE}>
						<KiloGatewayAccountLoadingState showSignOut={false} showDashboard={false} />
					</div>
				</FieldSet>
			) : null}
		</div>
	);
}

/** Sized to the Sign in / Sign out button the loaded row will show. */
function AccountActionSkeleton({ signedIn }: { signedIn: boolean }) {
	return signedIn ? (
		<ButtonSkeleton>
			<LogOutIcon data-icon="inline-start" />
			Sign out
		</ButtonSkeleton>
	) : (
		<ButtonSkeleton>
			<LogInIcon data-icon="inline-start" />
			Sign in
		</ButtonSkeleton>
	);
}
