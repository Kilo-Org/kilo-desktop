import { ArrowUpRightIcon, Building2Icon, SparklesIcon, ZapIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Item,
	ItemContent,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from "@kilo-desktop/ui/components/item";
import { Separator } from "@kilo-desktop/ui/components/separator";
import { SUMMARY_CARD_FILL } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { AccountStoreError } from "@kilo-desktop/plugin-core/contracts";

import { KiloMark } from "./KiloMark";

const SIGN_IN_BENEFITS = [
	{ Icon: SparklesIcon, label: "500+ models" },
	{ Icon: ZapIcon, label: "Credits & Kilo Pass" },
	{ Icon: Building2Icon, label: "Team workspaces" },
] as const;

/** Signed-out CTA used by Settings and the first-run onboarding wizard. */
export function KiloSignInCard({
	onLogin,
	onReconnect,
	onSignOut,
	onRefresh,
	embedded = false,
	expired = false,
	reconnect = false,
	storeError,
}: {
	onLogin: () => void;
	/** Reconnects an existing pre-UTS Kilo sign-in instead of a fresh sign-in. */
	onReconnect?: () => void;
	/** Clears an inactive grant or broken local store that keeps the account unavailable. */
	onSignOut?: () => void;
	/** Re-checks local credential-store availability after external recovery. */
	onRefresh?: () => void;
	/** Skip the outer frame when nested inside another bordered card. */
	embedded?: boolean;
	/** The previous sign-in stopped working, so this asks to sign in again. */
	expired?: boolean;
	/** A previous Kilo sign-in on this device waits on the managed reconnect. */
	reconnect?: boolean;
	/** Local credential-store failure preventing sign-in until recovered. */
	storeError?: AccountStoreError | undefined;
}) {
	const needsSignOut = (expired || storeError?.canSignOut === true) && Boolean(onSignOut);
	return (
		<div
			className={cn("overflow-hidden", !embedded && cn(SUMMARY_CARD_FILL, "rounded-lg"))}
			data-qa-id="kilo-account-signed-out"
		>
			<div className="flex flex-col items-center px-6 pt-6 pb-5 text-center">
				<KiloMark />
				<h2 className="mt-4 text-sm font-medium">
					{expired
						? "Your Kilo sign-in has expired or was revoked"
						: storeError
							? "Kilo credential store unavailable"
							: reconnect
								? "Reconnect your Kilo account"
								: "Connect your Kilo account"}
				</h2>
				<p className="text-muted-foreground mt-1.5 max-w-sm text-sm text-balance">
					{expired
						? onSignOut
							? "Sign out, then sign in again to keep using your models, credit balance, and team workspaces."
							: "Sign in again to keep using your models, credit balance, and team workspaces."
						: storeError
							? storeError.message
							: reconnect
								? "A previous Kilo sign-in is still on this device. Reconnect it to keep your models, credit balance, and team workspaces."
								: "One connection for frontier models, your credit balance, and team workspaces — without leaving the app."}
				</p>
				{needsSignOut ? (
					<Button
						type="button"
						className="mt-4"
						onClick={onSignOut}
						data-qa-id="kilo-account-sign-out"
					>
						Sign out
					</Button>
				) : storeError && onRefresh ? (
					<Button
						type="button"
						className="mt-4"
						onClick={onRefresh}
						data-qa-id="kilo-account-store-retry"
					>
						Try again
					</Button>
				) : (
					<Button
						type="button"
						className="mt-4"
						onClick={reconnect ? onReconnect : onLogin}
						data-qa-id={reconnect ? "kilo-account-reconnect" : "kilo-account-login"}
					>
						{reconnect ? "Reconnect Kilo" : "Sign in"}
						<ArrowUpRightIcon data-icon="inline-end" />
					</Button>
				)}
			</div>
			<Separator />
			<ItemGroup className="grid grid-cols-3 gap-2 p-3">
				{SIGN_IN_BENEFITS.map(({ Icon, label }) => (
					<Item key={label} variant="muted" role="listitem" className="flex-col justify-center">
						<ItemMedia variant="icon" className="text-primary-ink">
							<Icon />
						</ItemMedia>
						<ItemContent className="items-center">
							<ItemTitle>{label}</ItemTitle>
						</ItemContent>
					</Item>
				))}
			</ItemGroup>
		</div>
	);
}
