import { useState } from "react";

import {
	ChevronDownIcon,
	ChevronRightIcon,
	CircleCheckIcon,
	LogInIcon,
	PackageIcon,
	RefreshCwIcon,
	SettingsIcon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	AnacondaAccount,
	type AnacondaAccountResult,
} from "@kilo-desktop/plugin-anaconda/contracts";
import {
	blockedPackageBy,
	ENVIRONMENTS_SETTINGS_SECTION,
	errorCardTitle,
	friendlyEnvironmentsError,
	keyedBlockedPackages,
	needsAnacondaSignIn,
	POLICY_NOTE_MESSAGE,
} from "@kilo-desktop/plugin-environments/contracts";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import type { NotebookEnvHandoverState, NotebookEnvSetupAction } from "../contracts/index.js";

export interface NotebookEnvHandoverBannerProps {
	readonly handover: NotebookEnvHandoverState;
	readonly onSetup: (action: NotebookEnvSetupAction) => void;
	readonly onUseDefaults: () => void;
	readonly onDismiss: () => void;
	readonly onCancel: () => void;
}

const selectSigningIn = (state: { signingIn: boolean }) => state.signingIn;

function fileName(target: string): string {
	return target.replaceAll("\\", "/").split("/").at(-1) ?? target;
}

function CoexistingNotice({
	ymlPath,
	alternatives,
}: {
	readonly ymlPath?: string | undefined;
	readonly alternatives?: readonly string[] | undefined;
}) {
	if (!alternatives || alternatives.length === 0) return null;
	const sourceLabel = ymlPath ? fileName(ymlPath) : "environment.yml";
	return (
		<p className="text-muted-foreground text-xs" data-qa-id="notebook-env-coexisting-notice">
			Using Conda ({sourceLabel}). Also found: {alternatives.join(", ")}
		</p>
	);
}

/**
 * Surfaces Kilo Desktop's conda environment setup, progress, channel prompts,
 * and org policy / Anaconda sign-in recovery above the embedded nteract frame.
 * Policy restrictions always render here in KD so they are never duplicated in nteract.
 */
export function NotebookEnvHandoverBanner({
	handover,
	onSetup,
	onUseDefaults,
	onDismiss,
	onCancel,
}: NotebookEnvHandoverBannerProps) {
	const [noticeDismissed, setNoticeDismissed] = useState(false);
	const [showDetail, setShowDetail] = useState(false);
	const [signInOutcome, setSignInOutcome] = useState<{
		readonly status: "failed";
		readonly reason: string;
	} | null>(null);
	const navigation = useDomainObject(Navigation);
	const anacondaAccount = useDomainObject(AnacondaAccount);
	const signingIn = useDomainObjectState(AnacondaAccount, selectSigningIn) ?? false;

	if (
		handover.status === "checking" ||
		handover.status === "non-conda" ||
		handover.status === "unavailable" ||
		handover.status === "dismissed"
	) {
		return null;
	}

	if (handover.status === "ready") {
		if (noticeDismissed || !handover.alternatives || handover.alternatives.length === 0) {
			return null;
		}
		return (
			<div
				className="bg-muted/40 border-border flex items-center justify-between gap-3 border-b px-3 py-1.5"
				data-qa-id="notebook-env-handover"
			>
				<div className="flex items-center gap-2">
					<CircleCheckIcon className="text-success size-3.5 shrink-0" aria-hidden="true" />
					<CoexistingNotice ymlPath={handover.ymlPath} alternatives={handover.alternatives} />
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label="Dismiss environment notice"
					data-qa-id="notebook-env-dismiss"
					onClick={() => setNoticeDismissed(true)}
				>
					<XIcon aria-hidden="true" />
				</Button>
			</div>
		);
	}

	if (handover.status === "running") {
		return (
			<div
				className="bg-muted/40 border-border flex items-center justify-between gap-3 border-b px-3 py-2 text-xs"
				data-qa-id="notebook-env-handover"
			>
				<div className="flex min-w-0 items-center gap-2">
					<Spinner className="size-3.5 shrink-0" aria-hidden="true" />
					<span className="text-foreground truncate font-medium" data-qa-id="notebook-env-progress">
						{handover.progressMessage ?? "Preparing conda environment…"}
					</span>
					{handover.envName ? (
						<span className="text-muted-foreground shrink-0">({handover.envName})</span>
					) : null}
				</div>
				<div className="flex items-center gap-2">
					<CoexistingNotice ymlPath={handover.ymlPath} alternatives={handover.alternatives} />
					{handover.jobId ? (
						<Button
							type="button"
							variant="outline"
							size="xs"
							data-qa-id="notebook-env-cancel"
							onClick={onCancel}
						>
							Cancel
						</Button>
					) : null}
				</div>
			</div>
		);
	}

	if (handover.status === "needs-channel") {
		const friendly = handover.error
			? friendlyEnvironmentsError(
					handover.error,
					"No conda channels are configured for this environment.",
				)
			: null;
		return (
			<div
				className="bg-card border-border flex flex-col gap-2 border-b px-3 py-2.5 text-xs"
				data-qa-id="notebook-env-handover"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex min-w-0 items-center gap-2">
						<TriangleAlertIcon className="text-warning size-4 shrink-0" aria-hidden="true" />
						<span className="text-foreground font-medium">No conda channels configured</span>
					</div>
					<div className="flex items-center gap-2">
						<Button
							type="button"
							size="xs"
							data-qa-id="notebook-env-use-defaults"
							onClick={onUseDefaults}
						>
							Use Anaconda defaults
						</Button>
						{navigation ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								data-qa-id="notebook-env-open-settings"
								onClick={() =>
									void navigation.methods.openSettings({ section: ENVIRONMENTS_SETTINGS_SECTION })
								}
							>
								<SettingsIcon data-icon="inline-start" aria-hidden="true" />
								Conda settings
							</Button>
						) : null}
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label="Dismiss environment setup"
							data-qa-id="notebook-env-dismiss"
							onClick={onDismiss}
						>
							<XIcon aria-hidden="true" />
						</Button>
					</div>
				</div>
				<p className="text-muted-foreground">
					{friendly?.message ??
						'No conda channels are configured for this environment. Add a channel in Conda settings, or use Anaconda\'s "defaults" channel.'}
				</p>
				<CoexistingNotice ymlPath={handover.ymlPath} alternatives={handover.alternatives} />
			</div>
		);
	}

	if (handover.status === "error") {
		const friendly = friendlyEnvironmentsError(
			handover.error,
			"Could not prepare the workspace conda environment.",
		);
		const title = errorCardTitle(friendly);
		const blocked = friendly.policy?.blocked ?? [];
		const showPolicyNote = friendly.policy?.policyNote === true;
		const signInNeeded = needsAnacondaSignIn(friendly.code);
		const retryAction: NotebookEnvSetupAction =
			handover.attemptedAction ?? (handover.ymlPath ? "build-yml" : "create-default");

		const handleSignIn = async () => {
			if (!anacondaAccount) return;
			setSignInOutcome(null);
			const result: AnacondaAccountResult = await anacondaAccount.methods.signIn(undefined);
			if (result.ok) {
				onSetup(retryAction);
			} else if (!result.cancelled) {
				setSignInOutcome({ status: "failed", reason: result.reason });
			}
		};

		return (
			<div
				className="bg-destructive/5 border-border flex flex-col gap-2 border-b px-3 py-2.5 text-xs"
				data-qa-id="notebook-env-handover"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex min-w-0 items-center gap-2">
						<TriangleAlertIcon className="text-destructive size-4 shrink-0" aria-hidden="true" />
						<span className="text-foreground font-medium" data-qa-id="notebook-env-error-title">
							{title}
						</span>
					</div>
					<div className="flex items-center gap-2">
						{signInNeeded && anacondaAccount ? (
							<Button
								type="button"
								size="xs"
								disabled={signingIn}
								data-qa-id="notebook-env-anaconda-signin"
								onClick={() => void handleSignIn()}
							>
								<LogInIcon data-icon="inline-start" aria-hidden="true" />
								{signingIn ? "Signing in…" : "Sign in to Anaconda"}
							</Button>
						) : null}
						<Button
							type="button"
							variant="outline"
							size="xs"
							data-qa-id="notebook-env-retry"
							onClick={() => onSetup(retryAction)}
						>
							<RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
							Retry
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label="Dismiss environment error"
							data-qa-id="notebook-env-dismiss"
							onClick={onDismiss}
						>
							<XIcon aria-hidden="true" />
						</Button>
					</div>
				</div>

				<p className="text-muted-foreground" data-qa-id="notebook-env-error-message">
					{friendly.message}
				</p>

				{blocked.length > 0 ? (
					<ul
						className="text-muted-foreground flex flex-col gap-1"
						data-qa-id="notebook-env-policy-blocked"
					>
						{keyedBlockedPackages(blocked).map(({ key, entry }) => (
							<li key={key} className="flex flex-col" data-qa-id="notebook-env-policy-blocked-item">
								<span className="text-foreground font-medium">
									{entry.version ? `${entry.package} ${entry.version}` : entry.package}
								</span>
								<span>{blockedPackageBy(entry)}</span>
								{entry.reason ? <span>Reason: {entry.reason}</span> : null}
							</li>
						))}
					</ul>
				) : null}

				{showPolicyNote ? (
					<p className="text-muted-foreground" data-qa-id="notebook-env-policy-note">
						{POLICY_NOTE_MESSAGE}
					</p>
				) : null}

				{signInOutcome ? <p className="text-destructive">{signInOutcome.reason}</p> : null}

				{friendly.detail ? (
					<div>
						<button
							type="button"
							className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
							data-qa-id="notebook-env-error-detail-toggle"
							onClick={() => setShowDetail((open) => !open)}
						>
							{showDetail ? (
								<ChevronDownIcon className="size-3" aria-hidden="true" />
							) : (
								<ChevronRightIcon className="size-3" aria-hidden="true" />
							)}
							Details
						</button>
						{showDetail ? (
							<pre
								className="bg-muted mt-1 max-h-32 overflow-auto rounded p-2 text-[11px] whitespace-pre-wrap"
								data-qa-id="notebook-env-error-detail"
							>
								{friendly.detail}
							</pre>
						) : null}
					</div>
				) : null}

				<CoexistingNotice ymlPath={handover.ymlPath} alternatives={handover.alternatives} />
			</div>
		);
	}

	// needs-create-default | needs-build-yml | needs-ipykernel
	const action: NotebookEnvSetupAction =
		handover.status === "needs-ipykernel"
			? "install-ipykernel"
			: handover.status === "needs-build-yml"
				? "build-yml"
				: "create-default";

	const heading =
		handover.status === "needs-ipykernel"
			? `Install ipykernel in ${handover.envName ?? "conda environment"}`
			: handover.status === "needs-build-yml"
				? `Create conda environment from ${handover.ymlPath ? fileName(handover.ymlPath) : "environment.yml"}`
				: `Create conda environment${handover.envName ? ` "${handover.envName}"` : ""}`;

	const actionLabel =
		handover.status === "needs-ipykernel" ? "Install ipykernel" : "Create environment";

	return (
		<div
			className="bg-muted/40 border-border flex flex-col gap-1.5 border-b px-3 py-2 text-xs"
			data-qa-id="notebook-env-handover"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<PackageIcon className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
					<span className="text-foreground truncate font-medium" data-qa-id="notebook-env-title">
						{heading}
					</span>
					{handover.channels && handover.channels.length > 0 ? (
						<span className="text-muted-foreground truncate">({handover.channels.join(", ")})</span>
					) : null}
				</div>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						size="xs"
						data-qa-id="notebook-env-create"
						onClick={() => onSetup(action)}
					>
						{actionLabel}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label="Dismiss environment prompt"
						data-qa-id="notebook-env-dismiss"
						onClick={onDismiss}
					>
						<XIcon aria-hidden="true" />
					</Button>
				</div>
			</div>
			<CoexistingNotice ymlPath={handover.ymlPath} alternatives={handover.alternatives} />
		</div>
	);
}
