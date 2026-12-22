import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRightIcon, CircleAlertIcon, CopyIcon } from "lucide-react";

import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { SUMMARY_CARD_FILL, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type {
	DeviceSignInState,
	OrganizationSwitchState,
} from "@kilo-desktop/plugin-core/contracts";

export function formatTime(seconds: number): string {
	const mins = Math.floor(seconds / 60);
	const secs = seconds % 60;
	return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/**
 * Seconds left on the device code, computed from the CLI's absolute deadline so
 * leaving and returning to the panel continues the same countdown; absent
 * without a deadline.
 */
export function useDeviceAuthCountdown(deviceAuth: {
	readonly status: string;
	readonly expiresAt?: number | undefined;
}): number | undefined {
	const expiresAt = deviceAuth.expiresAt;
	const status = deviceAuth.status;
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		if (status !== "waiting" || expiresAt === undefined) return;
		const sync = window.setTimeout(() => setNow(Date.now()), 0);
		const id = window.setInterval(() => {
			const current = Date.now();
			setNow(current);
			if (current >= expiresAt) window.clearInterval(id);
		}, 1000);
		if (Date.now() >= expiresAt) window.clearInterval(id);
		return () => {
			window.clearTimeout(sync);
			window.clearInterval(id);
		};
	}, [status, expiresAt]);

	if (expiresAt === undefined) return undefined;
	return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

/**
 * Device-auth waiting / error panel for Kilo Gateway login.
 * Opens the browser automatically via the auth provider; shows the enterable code.
 */
export function DeviceAuthPanel({
	deviceAuth,
	onCancel,
	onRetry,
	onConfirm,
	onOpenBrowser,
	onCopy,
	embedded = false,
}: {
	deviceAuth: DeviceSignInState;
	onCancel: () => void;
	onRetry: () => void;
	/** Confirms the held managed reconnect for its attempt id. */
	onConfirm?: (attemptID: string) => void;
	onOpenBrowser: (url: string) => void;
	onCopy: (text: string) => void;
	/** Skip the outer frame when nested inside another bordered card. */
	embedded?: boolean;
}) {
	if (deviceAuth.status === "initiating") {
		return (
			<Panel state="initiating" embedded={embedded}>
				<div className={cn("flex items-center justify-between gap-3", !embedded && "p-4")}>
					<div className="text-muted-foreground flex items-center gap-2 text-sm">
						<Spinner className="text-primary-ink size-4" />
						<span>Contacting Kilo…</span>
					</div>
					<Button type="button" variant="ghost" onClick={onCancel} data-qa-id="kilo-account-cancel">
						Cancel
					</Button>
				</div>
			</Panel>
		);
	}

	if (deviceAuth.status === "error") {
		return (
			<Panel
				state="error"
				embedded={embedded}
				className={embedded ? "bg-destructive/5" : "border-destructive/40 bg-destructive/5"}
			>
				<div className="flex items-start gap-3 p-4">
					<CircleAlertIcon className="text-destructive mt-0.5 size-4 shrink-0" />
					<div className="min-w-0 flex-1">
						<p className="text-sm font-medium">Sign-in failed</p>
						{deviceAuth.error ? (
							<p
								className="text-muted-foreground mt-1 text-sm break-words"
								data-qa-id="kilo-account-device-error"
							>
								{deviceAuth.error}
							</p>
						) : null}
						<div className="mt-3 flex flex-wrap items-center gap-2">
							<Button type="button" onClick={onRetry} data-qa-id="kilo-account-retry">
								Try again
							</Button>
							<Button
								type="button"
								variant="ghost"
								onClick={onCancel}
								data-qa-id="kilo-account-cancel"
							>
								Cancel
							</Button>
						</div>
					</div>
				</div>
			</Panel>
		);
	}

	if (deviceAuth.status === "confirming") {
		const account = deviceAuth.account;
		return (
			<Panel state="confirming" embedded={embedded}>
				<div className={cn("flex flex-col gap-3", !embedded && "p-4")}>
					<div>
						<p className="text-sm font-medium">Confirm this Kilo account</p>
						<p className="text-muted-foreground mt-1 text-sm break-words">
							Kilo verified{" "}
							{account?.name
								? `${account.name} (${account.email})`
								: (account?.email ?? "this account")}
							. Attach it to this device?
						</p>
					</div>
					{deviceAuth.error ? (
						<p
							className="text-destructive text-sm break-words"
							data-qa-id="kilo-account-confirm-error"
						>
							{deviceAuth.error}
						</p>
					) : null}
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							disabled={!deviceAuth.attemptID || deviceAuth.busy === true}
							onClick={() => deviceAuth.attemptID && onConfirm?.(deviceAuth.attemptID)}
							data-qa-id="kilo-account-confirm"
						>
							{deviceAuth.busy ? "Confirming…" : "Confirm account"}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={deviceAuth.busy === true}
							onClick={onCancel}
							data-qa-id="kilo-account-cancel"
						>
							Cancel
						</Button>
					</div>
				</div>
			</Panel>
		);
	}

	if (deviceAuth.status === "finishing") {
		return (
			<Panel state="finishing" embedded={embedded}>
				<div
					className={cn(
						"text-muted-foreground flex items-center gap-2 text-sm",
						!embedded && "p-4",
					)}
				>
					<Spinner className="text-primary-ink size-4" />
					<span>Finishing connection…</span>
				</div>
			</Panel>
		);
	}

	if (deviceAuth.status !== "waiting") return null;

	return (
		<WaitingDeviceAuth
			key={deviceAuth.expiresAt ?? "none"}
			deviceAuth={deviceAuth}
			embedded={embedded}
			onCancel={onCancel}
			onOpenBrowser={onOpenBrowser}
			onCopy={onCopy}
		/>
	);
}

function WaitingDeviceAuth({
	deviceAuth,
	embedded,
	onCancel,
	onOpenBrowser,
	onCopy,
}: {
	deviceAuth: DeviceSignInState;
	embedded: boolean;
	onCancel: () => void;
	onOpenBrowser: (url: string) => void;
	onCopy: (text: string) => void;
}) {
	const remaining = useDeviceAuthCountdown(deviceAuth);

	return (
		<Panel state="waiting" embedded={embedded}>
			<div className={cn("flex flex-col gap-4", !embedded && "p-4")}>
				<div className="flex flex-col gap-1">
					<p className="text-sm font-medium">Approve in your browser</p>
					<p className="text-muted-foreground text-sm">
						{deviceAuth.code
							? "We opened a browser window for you. If it didn’t open, use the link below and enter this code."
							: "We opened a browser window for you. Finish signing in there to continue."}
					</p>
				</div>

				{deviceAuth.code ? (
					<div className="bg-foreground/[0.04] overflow-hidden rounded-lg">
						<SummaryCard.Row>
							<SummaryCard.Content>
								<SummaryCard.Description>Confirmation code</SummaryCard.Description>
								<SummaryCard.Title>
									<code
										className="block truncate text-xl font-semibold tracking-[0.18em]"
										data-qa-id="kilo-account-device-code"
									>
										{deviceAuth.code}
									</code>
								</SummaryCard.Title>
							</SummaryCard.Content>
							<SummaryCard.Actions>
								<Button
									type="button"
									variant="secondary"
									onClick={() => deviceAuth.code && onCopy(deviceAuth.code)}
									data-qa-id="kilo-account-copy-code"
								>
									<CopyIcon data-icon="inline-start" />
									Copy code
								</Button>
							</SummaryCard.Actions>
						</SummaryCard.Row>
					</div>
				) : null}

				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs whitespace-nowrap">
						<Spinner className="size-3.5" />
						<span>Waiting for approval</span>
						{remaining !== undefined ? (
							<>
								<span aria-hidden="true">·</span>
								<span
									className="tabular-nums"
									data-qa-id="kilo-account-countdown"
									aria-label={`${formatTime(remaining)} remaining`}
								>
									{formatTime(remaining)}
								</span>
							</>
						) : null}
					</span>

					<div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap sm:justify-end">
						<Button
							type="button"
							variant="ghost"
							onClick={onCancel}
							data-qa-id="kilo-account-cancel"
						>
							Cancel
						</Button>
						{deviceAuth.verificationUrl ? (
							<>
								<Button
									type="button"
									variant="secondary"
									onClick={() => onCopy(deviceAuth.verificationUrl!)}
									data-qa-id="kilo-account-copy-url"
								>
									<CopyIcon data-icon="inline-start" />
									Copy link
								</Button>
								<ExternalLink
									href={deviceAuth.verificationUrl}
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
			</div>
		</Panel>
	);
}

/**
 * Approval / progress / error panel for a managed organization switch or
 * required SSO organization authorization.
 */
export function OrganizationSwitchPanel({
	organizationSwitch,
	onCancel,
	onRetry,
	onDismiss,
	onOpenBrowser,
	onCopy,
	embedded = false,
}: {
	organizationSwitch: OrganizationSwitchState;
	onCancel: () => void;
	onRetry: (organizationId: string | null) => void;
	onDismiss: () => void;
	onOpenBrowser: (url: string) => void;
	onCopy: (text: string) => void;
	embedded?: boolean;
}) {
	if (organizationSwitch.status === "idle") return null;

	const targetLabel = organizationSwitch.organizationName ?? "organization";

	if (organizationSwitch.status === "starting") {
		return (
			<OrgPanel state="starting" embedded={embedded}>
				<div className={cn("flex items-center justify-between gap-3", !embedded && "p-4")}>
					<div className="text-muted-foreground flex items-center gap-2 text-sm">
						<Spinner className="text-primary-ink size-4" />
						<span>Authorizing {targetLabel}…</span>
					</div>
					<Button
						type="button"
						variant="ghost"
						onClick={onCancel}
						data-qa-id="kilo-account-org-cancel"
					>
						Cancel
					</Button>
				</div>
			</OrgPanel>
		);
	}

	if (organizationSwitch.status === "finishing") {
		return (
			<OrgPanel state="finishing" embedded={embedded}>
				<div
					className={cn(
						"text-muted-foreground flex items-center gap-2 text-sm",
						!embedded && "p-4",
					)}
				>
					<Spinner className="text-primary-ink size-4" />
					<span>Finishing {targetLabel} setup…</span>
				</div>
			</OrgPanel>
		);
	}

	if (organizationSwitch.status === "error") {
		return (
			<OrgPanel
				state="error"
				embedded={embedded}
				className={embedded ? "bg-destructive/5" : "border-destructive/40 bg-destructive/5"}
			>
				<div className="flex items-start gap-3 p-4" data-qa-id="kilo-account-org-error">
					<CircleAlertIcon className="text-destructive mt-0.5 size-4 shrink-0" />
					<div className="min-w-0 flex-1">
						<p className="text-sm font-medium">Could not switch organization</p>
						<p
							className="text-muted-foreground mt-1 text-sm break-words"
							data-qa-id="kilo-account-org-error-message"
						>
							{organizationSwitch.error}
						</p>
						<div className="mt-3 flex flex-wrap items-center gap-2">
							{organizationSwitch.retryable ? (
								<Button
									type="button"
									onClick={() => onRetry(organizationSwitch.organizationId)}
									data-qa-id="kilo-account-org-retry"
								>
									Try again
								</Button>
							) : null}
							<Button
								type="button"
								variant="ghost"
								onClick={onDismiss}
								data-qa-id="kilo-account-org-dismiss"
							>
								Dismiss
							</Button>
						</div>
					</div>
				</div>
			</OrgPanel>
		);
	}

	return (
		<WaitingOrganizationAuth
			key={organizationSwitch.expiresAt ?? organizationSwitch.attemptID}
			organizationSwitch={organizationSwitch}
			targetLabel={targetLabel}
			embedded={embedded}
			onCancel={onCancel}
			onOpenBrowser={onOpenBrowser}
			onCopy={onCopy}
		/>
	);
}

function WaitingOrganizationAuth({
	organizationSwitch,
	targetLabel,
	embedded,
	onCancel,
	onOpenBrowser,
	onCopy,
}: {
	organizationSwitch: Extract<OrganizationSwitchState, { status: "waiting" }>;
	targetLabel: string;
	embedded: boolean;
	onCancel: () => void;
	onOpenBrowser: (url: string) => void;
	onCopy: (text: string) => void;
}) {
	const remaining = useDeviceAuthCountdown(organizationSwitch);

	return (
		<OrgPanel state="waiting" embedded={embedded}>
			<div className={cn("flex flex-col gap-4", !embedded && "p-4")}>
				<div className="flex flex-col gap-1">
					<p className="text-sm font-medium">Authorize {targetLabel} in your browser</p>
					<p className="text-muted-foreground text-sm">
						{organizationSwitch.kind === "device"
							? "We opened a browser window for you. Confirm the code below to authorize organization access."
							: "Complete organization approval in your browser to continue."}
					</p>
				</div>

				{organizationSwitch.kind === "device" && organizationSwitch.code ? (
					<div className="bg-foreground/[0.04] overflow-hidden rounded-lg">
						<SummaryCard.Row>
							<SummaryCard.Content>
								<SummaryCard.Description>Confirmation code</SummaryCard.Description>
								<SummaryCard.Title>
									<code
										className="block truncate text-xl font-semibold tracking-[0.18em]"
										data-qa-id="kilo-account-org-device-code"
									>
										{organizationSwitch.code}
									</code>
								</SummaryCard.Title>
							</SummaryCard.Content>
							<SummaryCard.Actions>
								<Button
									type="button"
									variant="secondary"
									onClick={() => organizationSwitch.code && onCopy(organizationSwitch.code)}
									data-qa-id="kilo-account-org-copy-code"
								>
									<CopyIcon data-icon="inline-start" />
									Copy code
								</Button>
							</SummaryCard.Actions>
						</SummaryCard.Row>
					</div>
				) : null}

				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs whitespace-nowrap">
						<Spinner className="size-3.5" />
						<span>Waiting for approval</span>
						{remaining !== undefined ? (
							<>
								<span aria-hidden="true">·</span>
								<span
									className="tabular-nums"
									data-qa-id="kilo-account-org-countdown"
									aria-label={`${formatTime(remaining)} remaining`}
								>
									{formatTime(remaining)}
								</span>
							</>
						) : null}
					</span>

					<div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap sm:justify-end">
						<Button
							type="button"
							variant="ghost"
							onClick={onCancel}
							data-qa-id="kilo-account-org-cancel"
						>
							Cancel
						</Button>
						<Button
							type="button"
							variant="secondary"
							onClick={() => onCopy(organizationSwitch.verificationUrl)}
							data-qa-id="kilo-account-org-copy-url"
						>
							<CopyIcon data-icon="inline-start" />
							Copy link
						</Button>
						<ExternalLink
							href={organizationSwitch.verificationUrl}
							onOpen={onOpenBrowser}
							className={buttonVariants()}
							data-qa-id="kilo-account-org-open-browser"
						>
							Open browser
							<ArrowUpRightIcon data-icon="inline-end" />
						</ExternalLink>
					</div>
				</div>
			</div>
		</OrgPanel>
	);
}

function Panel({
	state,
	className,
	embedded = false,
	children,
}: {
	state: string;
	className?: string;
	embedded?: boolean;
	children: ReactNode;
}) {
	return (
		<div
			className={cn("overflow-hidden", !embedded && cn(SUMMARY_CARD_FILL, "rounded-lg"), className)}
			data-qa-id="kilo-account-device-auth"
			data-state={state}
		>
			{children}
		</div>
	);
}

function OrgPanel({
	state,
	className,
	embedded = false,
	children,
}: {
	state: string;
	className?: string;
	embedded?: boolean;
	children: ReactNode;
}) {
	return (
		<div
			className={cn("overflow-hidden", !embedded && cn(SUMMARY_CARD_FILL, "rounded-lg"), className)}
			data-qa-id="kilo-account-org-auth"
			data-state={state}
		>
			{children}
		</div>
	);
}
