import {
	ArrowUpRightIcon,
	Building2Icon,
	CheckIcon,
	CopyIcon,
	SearchIcon,
	SparklesIcon,
	ZapIcon,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";

import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	DeviceAuthPanel,
	formatTime,
	OrganizationSwitchPanel,
	useDeviceAuthCountdown,
} from "../settings/DeviceAuthPanel";
import type { DeviceSignInState } from "@kilo-desktop/plugin-core/contracts";
import { activeOrganizationName, resolveOrganizationAccess } from "../kilo-account";
import type { KiloAccountView } from "../use-kilo-account";
import { KiloMark } from "../settings/KiloMark";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import { filterShowcaseModels, SHOWCASE_QUERIES, typingScript } from "./showcase-models";

const BENEFITS = [
	{
		Icon: SparklesIcon,
		title: "500+ models",
		description: "Frontier and open models from every major lab.",
	},
	{
		Icon: ZapIcon,
		title: "Credits & Kilo Pass",
		description: "One balance across every provider.",
	},
	{
		Icon: Building2Icon,
		title: "Team workspaces",
		description: "Organization settings and billing, shared.",
	},
] as const;

export function SignInStep({
	auth,
	onCopy,
}: {
	auth: KiloAccountView;
	onCopy: (text: string) => void;
}) {
	if (auth.signOutError) {
		return (
			<div className="flex flex-col gap-6">
				<div className="flex flex-col items-start gap-2.5">
					<span className="text-sm font-medium">Finish signing out of Kilo</span>
					<span className="text-muted-foreground text-sm">{auth.signOutError}</span>
					<Button type="button" onClick={auth.signOut} data-qa-id="kilo-account-signout-retry">
						Retry sign out
					</Button>
				</div>
			</div>
		);
	}

	if (auth.deviceSignIn.status === "waiting") {
		return (
			<ApproveInBrowser
				key={auth.deviceSignIn.expiresAt ?? "none"}
				deviceAuth={auth.deviceSignIn}
				onCancel={auth.cancelSignIn}
				onOpenBrowser={auth.openExternal}
				onCopy={onCopy}
			/>
		);
	}

	if (auth.deviceSignIn.status !== "idle") {
		return (
			<DeviceAuthPanel
				deviceAuth={auth.deviceSignIn}
				onCancel={auth.cancelSignIn}
				onRetry={auth.deviceSignIn.reconnect ? auth.reconnect : auth.signIn}
				onConfirm={auth.confirmSignIn}
				onOpenBrowser={auth.openExternal}
				onCopy={onCopy}
			/>
		);
	}

	if (auth.signedIn === null) {
		return (
			<div
				data-qa-id="onboarding-connecting"
				className="text-muted-foreground flex items-center gap-3 text-sm"
			>
				<Spinner />
				Connecting to Kilo…
			</div>
		);
	}

	if (auth.signedIn !== true && auth.signInExpired) {
		return (
			<div className="flex flex-col gap-6">
				<div className="flex flex-col items-start gap-2.5">
					<span className="text-sm font-medium">Your Kilo sign-in has expired</span>
					<span className="text-muted-foreground text-sm">
						Sign out of the stored Kilo grant, then sign in again.
					</span>
					<Button type="button" onClick={auth.signOut} data-qa-id="kilo-account-sign-out">
						Sign out
					</Button>
				</div>
			</div>
		);
	}

	if (auth.signedIn !== true && auth.storeError) {
		return (
			<div className="flex flex-col gap-6">
				<div className="flex flex-col items-start gap-2.5">
					<span className="text-sm font-medium">Kilo credential store unavailable</span>
					<span className="text-muted-foreground text-sm">{auth.storeError.message}</span>
					{auth.storeError.canSignOut ? (
						<Button type="button" onClick={auth.signOut} data-qa-id="kilo-account-sign-out">
							Sign out
						</Button>
					) : (
						<Button
							type="button"
							disabled={auth.refreshing}
							onClick={auth.refresh}
							data-qa-id="kilo-account-store-retry"
						>
							{auth.refreshing ? "Retrying…" : "Try again"}
						</Button>
					)}
				</div>
			</div>
		);
	}

	if (auth.signedIn === true) {
		if (auth.organizationSwitch.status !== "idle") {
			return (
				<OrganizationSwitchPanel
					organizationSwitch={auth.organizationSwitch}
					onCancel={auth.cancelOrganizationSwitch}
					onRetry={auth.selectOrganization}
					onDismiss={auth.dismissOrganizationError}
					onOpenBrowser={auth.openExternal}
					onCopy={onCopy}
				/>
			);
		}
		if (auth.profile === null) {
			if (auth.profileError) {
				return (
					<div data-qa-id="onboarding-profile-error" className="flex flex-col gap-3">
						<span className="text-sm font-medium">Could not load your Kilo account</span>
						<span className="text-muted-foreground text-sm">{auth.profileError}</span>
						<div className="flex items-center gap-2">
							<Button
								type="button"
								variant="secondary"
								disabled={auth.refreshing}
								onClick={auth.refresh}
								data-qa-id="kilo-account-profile-retry"
							>
								{auth.refreshing ? "Retrying…" : "Try again"}
							</Button>
							<Button type="button" variant="ghost" onClick={auth.signOut}>
								Sign out
							</Button>
						</div>
					</div>
				);
			}
			return (
				<div
					data-qa-id="onboarding-loading-profile"
					className="text-muted-foreground flex items-center gap-3 text-sm"
				>
					<Spinner />
					Loading your Kilo account…
				</div>
			);
		}
		const orgAccess = resolveOrganizationAccess(auth.profile);
		if (orgAccess.status === "needs_authorization") {
			return (
				<div data-qa-id="onboarding-org-required" className="flex flex-col gap-4">
					<div className="flex flex-col gap-1">
						<span className="text-sm font-medium">Authorize your organization</span>
						<span className="text-muted-foreground text-sm">
							{orgAccess.organizations.length === 1
								? `Authorize ${orgAccess.organizations[0]!.name} to use Kilo Gateway models.`
								: "Choose an organization to authorize access to Kilo Gateway models."}
						</span>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{orgAccess.organizations.map((org) => (
							<Button
								key={org.id}
								type="button"
								onClick={() => auth.selectOrganization(org.id)}
								data-qa-id="kilo-account-org-authorize"
							>
								Authorize {org.name}
							</Button>
						))}
					</div>
				</div>
			);
		}
		if (orgAccess.status === "blocked") {
			return (
				<div data-qa-id="onboarding-org-blocked" className="flex flex-col gap-3">
					<span className="text-sm font-medium">Organization access blocked</span>
					<span className="text-muted-foreground text-sm">{orgAccess.message}</span>
					<div>
						<Button type="button" variant="secondary" onClick={auth.signOut}>
							Sign out
						</Button>
					</div>
				</div>
			);
		}
		if (orgAccess.status === "context_unavailable") {
			return (
				<div data-qa-id="onboarding-org-context-error" className="flex flex-col gap-3">
					<span className="text-sm font-medium">Could not verify organization access</span>
					<span className="text-muted-foreground text-sm">{orgAccess.message}</span>
					<div>
						<Button type="button" variant="secondary" onClick={auth.refresh}>
							Try again
						</Button>
					</div>
				</div>
			);
		}
		const name = auth.profile?.profile.name ?? auth.profile?.profile.email ?? "Kilo";
		const email = auth.profile?.profile.name ? auth.profile?.profile.email : null;
		const orgName = activeOrganizationName(auth.profile);
		const detail =
			email && orgName
				? `${email} · ${orgName}`
				: (orgName ?? email ?? "Continue to create your first workspace.");
		return (
			<div data-qa-id="onboarding-signed-in" className="flex items-center gap-4">
				<span className="bg-success-surface text-success grid size-10 shrink-0 place-items-center rounded-full">
					<CheckIcon className="size-5" aria-hidden="true" />
				</span>
				<div className="flex min-w-0 flex-col">
					<span className="truncate text-sm font-medium">Signed in as {name}</span>
					<span className="text-muted-foreground truncate text-sm">{detail}</span>
				</div>
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col items-start gap-2.5">
				<Button
					type="button"
					onClick={auth.legacyAccount ? auth.reconnect : auth.signIn}
					data-qa-id={auth.legacyAccount ? "kilo-account-reconnect" : "kilo-account-login"}
				>
					<KiloMark className="size-4 text-current" />
					{auth.legacyAccount ? "Reconnect Kilo" : "Sign in with Kilo"}
					<ArrowUpRightIcon data-icon="inline-end" />
				</Button>
				<span className="text-muted-foreground text-xs">
					Opens your browser to finish signing in.
				</span>
			</div>
			<ul className="flex flex-col gap-4">
				{BENEFITS.map(({ Icon, title, description }) => (
					<li key={title} className="flex items-start gap-3">
						<span className="bg-muted text-foreground grid size-8 shrink-0 place-items-center rounded-lg">
							<Icon className="size-4" aria-hidden="true" />
						</span>
						<div className="flex flex-col">
							<span className="text-sm font-medium">{title}</span>
							<span className="text-muted-foreground text-sm">{description}</span>
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}

/**
 * Onboarding's waiting-for-approval view: the confirmation code as the focal
 * point with the countdown beneath it, then a row of actions. Other device-auth
 * states (contacting, error, finishing) reuse the shared panel.
 */
function ApproveInBrowser({
	deviceAuth,
	onCancel,
	onOpenBrowser,
	onCopy,
}: {
	deviceAuth: DeviceSignInState;
	onCancel: () => void;
	onOpenBrowser: (url: string) => void;
	onCopy: (text: string) => void;
}) {
	const remaining = useDeviceAuthCountdown(deviceAuth);
	const { code, verificationUrl } = deviceAuth;

	return (
		<div data-qa-id="kilo-account-device-auth" data-state="waiting" className="flex flex-col gap-5">
			<div className="flex flex-col gap-1">
				<span className="text-sm font-medium">Approve the sign-in in your browser</span>
				<span className="text-muted-foreground text-sm">
					{code
						? "Check that this code matches the one shown there."
						: "We opened a browser window for you. Finish signing in there to continue."}
				</span>
			</div>

			{code ? (
				<div className="bg-foreground/5 flex items-center justify-between gap-3 rounded-xl py-3 pr-2 pl-4">
					<code
						className="truncate text-2xl font-semibold tracking-[0.2em]"
						data-qa-id="kilo-account-device-code"
					>
						{code}
					</code>
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label="Copy code"
						onClick={() => onCopy(code)}
						data-qa-id="kilo-account-copy-code"
					>
						<CopyIcon />
					</Button>
				</div>
			) : null}

			<span className="text-muted-foreground -mt-2 flex items-center gap-2 text-xs">
				<Spinner className="size-3.5" />
				Waiting for approval
				{remaining !== undefined ? (
					<>
						<span aria-hidden="true">·</span>
						<span className="tabular-nums" aria-label={`${formatTime(remaining)} remaining`}>
							{formatTime(remaining)}
						</span>
					</>
				) : null}
			</span>

			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="ghost"
					className="mr-auto -ml-2.5"
					onClick={onCancel}
					data-qa-id="kilo-account-cancel"
				>
					Cancel
				</Button>
				{verificationUrl ? (
					<>
						<Button
							type="button"
							variant="outline"
							onClick={() => onCopy(verificationUrl)}
							data-qa-id="kilo-account-copy-url"
						>
							<CopyIcon data-icon="inline-start" />
							Copy link
						</Button>
						<ExternalLink
							href={verificationUrl}
							onOpen={onOpenBrowser}
							className={buttonVariants()}
							data-qa-id="kilo-account-open-browser"
						>
							Open browser
							<ArrowUpRightIcon data-icon="inline-end" />
						</ExternalLink>
					</>
				) : null}
			</div>
		</div>
	);
}

const SCRIPT = typingScript(SHOWCASE_QUERIES);

/** Steps through the typing script forever; frozen on the idle list under reduced motion. */
function useScriptedQuery(): string {
	const reduceMotion = useReducedMotion() === true;
	const [frame, setFrame] = useState(0);
	useEffect(() => {
		if (reduceMotion) return;
		const timer = window.setTimeout(
			() => setFrame((current) => (current + 1) % SCRIPT.length),
			SCRIPT[frame]!.holdMs,
		);
		return () => window.clearTimeout(timer);
	}, [frame, reduceMotion]);
	return reduceMotion ? "" : SCRIPT[frame]!.text;
}

/**
 * Decorative model picker that types its own searches ("cl", "gpt", "gem")
 * and filters live. The search field is top-anchored in a fixed-height frame
 * so only the results grow and shrink.
 */
export function SignInShowcase() {
	const query = useScriptedQuery();
	const models = filterShowcaseModels(query);

	return (
		<div className="h-80">
			<div className="bg-popover text-popover-foreground overflow-hidden rounded-2xl shadow-xl shadow-black/25">
				<div className="bg-foreground/3 flex h-11 items-center gap-2.5 px-4 text-sm">
					<SearchIcon className="text-muted-foreground size-4 shrink-0" />
					{query ? <span>{query}</span> : null}
					<motion.span
						aria-hidden="true"
						className="bg-foreground -mx-1.5 h-4 w-px"
						animate={{ opacity: [1, 1, 0, 0] }}
						transition={{ duration: 1, repeat: Infinity, times: [0, 0.5, 0.5, 1] }}
					/>
					{query ? null : <span className="text-muted-foreground">Search 500+ models</span>}
				</div>
				<ul className="flex flex-col gap-0.5 px-2.5 py-1.5">
					<AnimatePresence initial={false} mode="popLayout">
						{models.map(({ provider, name, lab }, index) => (
							<motion.li
								key={name}
								layout="position"
								initial={{ opacity: 0 }}
								animate={{ opacity: 1 }}
								exit={{ opacity: 0 }}
								transition={{ duration: 0.15 }}
								className={cn(
									"flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm",
									index === 0 && "bg-foreground/6",
								)}
							>
								<ProviderIcon provider={provider} variant="color" size={16} />
								<MatchedName name={name} query={query} />
								<span className="text-muted-foreground text-xs">{lab}</span>
								<CheckIcon className={cn("size-3.5", index !== 0 && "invisible")} />
							</motion.li>
						))}
					</AnimatePresence>
				</ul>
				<div className="bg-foreground/3 text-muted-foreground flex h-8 items-center px-4 text-[11px]">
					{query ? `${models.length} matches` : "500+ models from every major lab"}
				</div>
			</div>
		</div>
	);
}

function MatchedName({ name, query }: { name: string; query: string }) {
	if (!query)
		return (
			<span className="flex-1 truncate" data-qa-id="showcase-model-name">
				{name}
			</span>
		);
	return (
		<span className="flex-1 truncate" data-qa-id="showcase-model-name">
			<span className="font-medium">{name.slice(0, query.length)}</span>
			<span className="text-muted-foreground">{name.slice(query.length)}</span>
		</span>
	);
}
