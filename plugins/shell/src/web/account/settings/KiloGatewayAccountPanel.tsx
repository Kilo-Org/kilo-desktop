import { ArrowUpRightIcon, CircleAlertIcon, RefreshCwIcon, ZapIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { Progress } from "@kilo-desktop/ui/components/progress";
import { SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { ButtonSkeleton } from "@kilo-desktop/ui/components/button-skeleton";
import { DeviceAuthPanel } from "./DeviceAuthPanel";
import { useKiloAccount, type KiloAccountView } from "../use-kilo-account";
import { KiloSignInCard } from "./KiloSignInCard";
import {
	formatBalance,
	formatPassShort,
	formatRenewalDate,
	isPersonalAccount,
	KILO_CREDITS_URL,
	passUsagePercent,
} from "../kilo-account";
import type { KiloProfile } from "@kilo-desktop/plugin-core/contracts";

/**
 * Kilo Gateway account body: device sign-in, profile, balance / Kilo Pass,
 * and sign-out. Kept free of a settings PageShell so the Providers page can
 * reuse its authorization and recovery states without duplicating the flow.
 */
export function KiloGatewayAccountPanel({
	showSignOut = true,
}: {
	/** When false, the host owns the sign-out control. */
	showSignOut?: boolean;
} = {}) {
	const auth = useKiloAccount();

	const copyText = auth.copyText;

	if (auth.connectionUnavailable) {
		return (
			<div
				className="flex flex-col gap-3 p-4"
				data-qa-id="kilo-account-settings"
				data-state="unavailable"
			>
				<p className="text-muted-foreground text-sm" data-qa-id="kilo-account-unavailable">
					{auth.unavailableMessage}
				</p>
			</div>
		);
	}

	// During device login the panel is the loading UI — it already shows
	// activity ("initiating" / "waiting" / "finishing"), so skeletons must not
	// take over while the profile refetch is still in flight.
	const showDeviceAuth = auth.deviceSignIn.status !== "idle";

	if (auth.isLoading && !showDeviceAuth) {
		return <KiloGatewayAccountLoadingState showSignOut={showSignOut} />;
	}

	const signedIn = auth.signedIn === true && auth.profile;
	const profileFailed = auth.signedIn === true && !auth.profile && Boolean(auth.profileError);
	const state = signedIn ? "signed-in" : profileFailed ? "profile-error" : "signed-out";

	return (
		<div
			className="divide-border-subtle min-w-0 divide-y"
			data-qa-id="kilo-account-settings"
			data-state={state}
		>
			{showDeviceAuth ? (
				<div className="p-4">
					<DeviceAuthPanel
						embedded
						deviceAuth={auth.deviceSignIn}
						onCancel={auth.cancelSignIn}
						onRetry={auth.deviceSignIn.reconnect ? auth.reconnect : auth.signIn}
						onConfirm={auth.confirmSignIn}
						onOpenBrowser={auth.openExternal}
						onCopy={copyText}
					/>
				</div>
			) : null}

			{!showDeviceAuth && profileFailed ? (
				<div className="flex flex-col gap-3 p-4">
					<ProfileLoadError
						message={auth.profileError ?? "Could not load your Kilo account"}
						retrying={auth.refreshing}
						onRetry={auth.refresh}
						{...(showSignOut ? { onLogout: auth.signOut } : {})}
					/>
				</div>
			) : null}

			{!showDeviceAuth && !signedIn && !profileFailed ? (
				<div className="p-4">
					<KiloSignInCard
						embedded
						expired={auth.signInExpired}
						reconnect={auth.legacyAccount}
						onLogin={auth.signIn}
						onReconnect={auth.reconnect}
						onSignOut={auth.signOut}
					/>
				</div>
			) : null}

			{signedIn && auth.profile ? (
				<SignedInView auth={auth} profile={auth.profile} showSignOut={showSignOut} />
			) : null}
		</div>
	);
}

/**
 * Placeholder for `SignedInView` while a known signed-in profile loads. The
 * profile decides which rows exist, so this reserves only the balance row and
 * its actions. The Kilo Pass row is left out: it is absent for organization
 * accounts and differs in height between "Get Kilo Pass" and the usage meter,
 * so guessing it would leave the card taller than what loads.
 */
export function KiloGatewayAccountLoadingState({
	showSignOut = true,
}: { showSignOut?: boolean } = {}) {
	return (
		<div
			className="divide-border-subtle min-w-0 divide-y"
			role="status"
			aria-label="Loading your Kilo account"
			data-qa-id="kilo-account-settings"
			data-state="loading"
		>
			<SummaryCard.Row className="p-4">
				<SummaryCard.Content className="gap-1">
					<SummaryCard.Description>
						<SkeletonText className="w-24" />
					</SummaryCard.Description>
					<p className="text-lg leading-6 font-semibold tabular-nums">
						<SkeletonText className="w-24" />
					</p>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<ButtonSkeleton>
						Top up
						<ArrowUpRightIcon data-icon="inline-end" />
					</ButtonSkeleton>
					{showSignOut ? <ButtonSkeleton>Sign out</ButtonSkeleton> : null}
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</div>
	);
}

function SignedInView({
	auth,
	profile,
	showSignOut,
}: {
	auth: KiloAccountView;
	profile: KiloProfile;
	showSignOut: boolean;
}) {
	const formattedBalance = profile.balance ? formatBalance(profile.balance.balance) : null;
	const [balanceWhole, balanceCents] = formattedBalance ? formattedBalance.split(".") : [];
	return (
		<>
			{profile.balance ? (
				<div data-qa-id="kilo-account-balance">
					<SummaryCard.Row className="p-4">
						<SummaryCard.Content className="gap-1">
							<div className="flex items-center gap-1">
								<span className="text-muted-foreground text-xs leading-4">Available balance</span>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									className="text-muted-foreground hover:text-foreground size-4.5"
									aria-label="Refresh balance"
									disabled={auth.refreshing}
									onClick={auth.refresh}
									data-qa-id="kilo-account-refresh"
								>
									<RefreshCwIcon className={cn("size-3", auth.refreshing && "animate-spin")} />
								</Button>
							</div>
							<span
								className="text-foreground text-lg leading-6 font-semibold tracking-tight tabular-nums"
								data-qa-id="kilo-account-balance-value"
							>
								{balanceWhole}
								{balanceCents !== undefined ? (
									<span className="text-muted-foreground font-medium">.{balanceCents}</span>
								) : null}
							</span>
						</SummaryCard.Content>
						<SummaryCard.Actions data-qa-id="kilo-account-actions">
							<ExternalLink
								href={KILO_CREDITS_URL}
								onOpen={auth.openExternal}
								className={buttonVariants({ variant: "secondary" })}
								data-qa-id="kilo-account-top-up"
							>
								Top up
								<ArrowUpRightIcon data-icon="inline-end" />
							</ExternalLink>
							{showSignOut ? <SignOutButton onLogout={auth.signOut} /> : null}
						</SummaryCard.Actions>
					</SummaryCard.Row>
				</div>
			) : showSignOut ? (
				<SummaryCard.Row data-qa-id="kilo-account-actions">
					<SummaryCard.Actions className="ml-auto">
						<SignOutButton onLogout={auth.signOut} />
					</SummaryCard.Actions>
				</SummaryCard.Row>
			) : null}

			{isPersonalAccount(profile) && profile.kiloPass ? (
				<div className="px-4 py-3">
					<KiloPassUsage pass={profile.kiloPass} />
				</div>
			) : null}
		</>
	);
}

function ProfileLoadError({
	message,
	retrying,
	onRetry,
	onLogout,
}: {
	message: string;
	retrying: boolean;
	onRetry: () => void;
	onLogout?: () => void;
}) {
	return (
		<>
			<AccountError
				qa="kilo-account-profile-error"
				title="Could not load your Kilo account"
				message={message}
				retrying={retrying}
				onRetry={onRetry}
				retryQa="kilo-account-profile-retry"
			/>
			{onLogout ? <SignOutButton onLogout={onLogout} /> : null}
		</>
	);
}

function AccountError({
	qa,
	title,
	message,
	retrying,
	onRetry,
	retryQa,
}: {
	qa: string;
	title: string;
	message: string;
	retrying: boolean;
	onRetry: () => void;
	retryQa: string;
}) {
	return (
		<Alert variant="destructive" data-qa-id={qa}>
			<CircleAlertIcon aria-hidden="true" />
			<AlertTitle>{title}</AlertTitle>
			<AlertDescription>
				<p className="break-words">{message}</p>
				<div className="mt-2 flex items-center gap-2">
					<Button
						type="button"
						variant="secondary"
						onClick={onRetry}
						disabled={retrying}
						data-qa-id={retryQa}
					>
						<RefreshCwIcon
							data-icon="inline-start"
							className={retrying ? "animate-spin" : undefined}
						/>
						Try again
					</Button>
				</div>
			</AlertDescription>
		</Alert>
	);
}

function SignOutButton({ onLogout }: { onLogout: () => void }) {
	return (
		<Button
			type="button"
			variant="secondary"

			className="ml-auto"
			onClick={onLogout}
			data-qa-id="kilo-account-logout"
		>
			Sign out
		</Button>
	);
}

function KiloPassUsage({ pass }: { pass: NonNullable<KiloProfile["kiloPass"]> }) {
	const percent = passUsagePercent(pass.currentPeriodUsageUsd, pass.currentPeriodBaseCreditsUsd);
	const renewal = pass.nextBillingAt ? formatRenewalDate(pass.nextBillingAt) : "";

	return (
		<div className="flex flex-col gap-2.5">
			<div className="flex items-center justify-between gap-3">
				<div className="flex items-center gap-2">
					<ZapIcon className="text-primary-ink size-4" />
					<span className="text-sm font-medium">Kilo Pass</span>
				</div>
				<span
					className="text-muted-foreground text-sm tabular-nums"
					data-qa-id="kilo-account-pass-usage"
				>
					{formatPassShort(pass.currentPeriodUsageUsd)} /{" "}
					{formatPassShort(pass.currentPeriodBaseCreditsUsd)}
				</span>
			</div>
			<Progress value={percent} aria-label="Kilo Pass usage" data-qa-id="kilo-account-pass-bar" />
			<div className="text-muted-foreground flex items-center justify-between gap-3 text-xs">
				<span className="tabular-nums">
					{Math.round(percent)}% used
					{pass.currentPeriodBonusCreditsUsd > 0
						? ` · +${formatBalance(pass.currentPeriodBonusCreditsUsd)} bonus`
						: ""}
				</span>
				{renewal ? <span>Renews {renewal}</span> : null}
			</div>
		</div>
	);
}
