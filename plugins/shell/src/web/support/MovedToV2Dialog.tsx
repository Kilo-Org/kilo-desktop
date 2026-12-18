import { useRef, useState } from "react";
import { DownloadIcon, InfoIcon, RotateCwIcon, TriangleAlertIcon } from "lucide-react";

import { KernelOs, type UpdaterState } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { KiloServer, type ServerStatus } from "@kilo-desktop/plugin-core/contracts";
import { Alert, AlertDescription } from "@kilo-desktop/ui/components/alert";
import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { awaitedStableVersion, STABLE_DOWNLOADS_URL } from "../updates/awaitingStable";
import { InstallUpdateDialog } from "../updates/InstallUpdateDialog";
import { updateAvailableLabel } from "../updates/updateActions";
import { useOpenDownload } from "../updates/useOpenDownload";
import { useUpdates } from "../updates/useUpdates";

/** Kilo's written steps for going back to Kilo v1 after a move to v2. */
export const V1_RESTORE_STEPS_URL = "https://kilo.ai/docs/getting-started/restore-v1";

const selectStatus = (state: ServerStatus) => state;

/**
 * Full-window blocking modal shown while the Kilo v1 CLI refuses to run
 * because this computer has moved to Kilo v2 (exit code 78). Blocks the
 * composer and workspace underneath until the user updates Kilo Desktop or
 * restores Kilo v1 and retries.
 */
export function MovedToV2Dialog() {
	const server = useDomainObject(KiloServer);
	const status = useDomainObjectState(KiloServer, selectStatus);
	const os = useDomainObject(KernelOs);
	const updates = useUpdates();
	const openDownload = useOpenDownload();
	const [updatePending, setUpdatePending] = useState(false);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [retrying, setRetrying] = useState(false);
	const panel = useRef<HTMLDivElement>(null);

	const isMovedToV2 = status?.status === "error" && status.reason === "moved-to-v2";
	const open = isMovedToV2 || (retrying && status?.status === "starting");
	if (!open) return null;

	const updateState = updates?.state ?? null;
	const downloadUrl = updateState?.status === "available" ? updateState.downloadUrl : null;
	const updateBusy =
		updatePending || updateState?.status === "checking" || updateState?.status === "downloading";
	const manualDownloadFallback =
		!updateState?.enabled ||
		awaitedStableVersion(updateState) !== null ||
		updateState.status === "up-to-date" ||
		updateState.status === "error";
	const updateStatus = updateState ? getUpdateStatusMessage(updateState) : null;

	const openRestoreSteps = async () => {
		try {
			if (os && (await os.methods.openExternal({ url: V1_RESTORE_STEPS_URL }))) return;
			toast.error("Could not open the restore steps", { description: V1_RESTORE_STEPS_URL });
		} catch (error) {
			toast.error("Could not open the restore steps", {
				description: error instanceof Error ? error.message : V1_RESTORE_STEPS_URL,
			});
		}
	};

	const checkForUpdates = async () => {
		if (!updates || updatePending) return;
		setUpdatePending(true);
		try {
			const result = await updates.check();
			if (!result.accepted && result.state.status !== "downloaded") {
				toast.info("An update check is already in progress.");
			}
		} catch (error) {
			toast.error("Could not check for updates", {
				description: error instanceof Error ? error.message : "An unexpected error occurred.",
			});
		}
		setUpdatePending(false);
	};

	const installUpdate = async () => {
		if (!updates || updatePending) return;
		setUpdatePending(true);
		try {
			const result = await updates.install();
			if (!result.accepted || result.state.message) {
				toast.error("Could not install update", {
					description: result.state.message ?? "The update is no longer ready to install.",
				});
			}
		} catch (error) {
			toast.error("Could not install update", {
				description: error instanceof Error ? error.message : "An unexpected error occurred.",
			});
		}
		setUpdatePending(false);
	};

	const retry = async () => {
		if (!server || retrying) return;
		setRetrying(true);
		try {
			await server.methods.restart(undefined);
		} catch {
			// A computer still on Kilo v2 fails right back into `moved-to-v2`.
		}
		setRetrying(false);
	};

	return (
		<>
			<Dialog
				open
				modal="trap-focus"
				disablePointerDismissal
				onOpenChange={(_next, details) => {
					details.cancel();
				}}
			>
				<DialogContent
					ref={panel}
					initialFocus={panel}
					showCloseButton={false}
					data-qa-id="moved-to-v2-dialog"
					className="sm:max-w-lg"
				>
					<DialogHeader className="gap-1.5">
						<div className="flex items-center gap-2">
							<TriangleAlertIcon aria-hidden="true" className="text-warning size-4 shrink-0" />
							<DialogTitle>You&apos;ve already started migrating to Kilo V2</DialogTitle>
						</div>
						<DialogDescription>
							This version of Kilo Desktop still runs Kilo V1 and can&apos;t open data migrated to
							Kilo V2. Update Kilo Desktop to continue with Kilo V2.
						</DialogDescription>
					</DialogHeader>

					<div className="flex flex-col gap-3">
						<Alert variant="info" data-qa-id="moved-to-v2-v1-notice">
							<InfoIcon aria-hidden="true" />
							<AlertDescription>
								Kilo V1 will no longer receive new features, bug fixes, or security updates.
							</AlertDescription>
						</Alert>

						{updateStatus ? (
							<p
								role="status"
								data-qa-id="moved-to-v2-update-status"
								className="text-muted-foreground text-xs"
							>
								{updateStatus}
							</p>
						) : null}

						<p className="text-muted-foreground text-xs">
							Need to go back to Kilo V1?{" "}
							<ExternalLink
								href={V1_RESTORE_STEPS_URL}
								onOpen={() => void openRestoreSteps()}
								data-qa-id="moved-to-v2-restore-steps"
								className="text-foreground/80 hover:text-foreground underline underline-offset-3"
							>
								Restore your V1 backup
							</ExternalLink>
							, then select Try again.
						</p>
					</div>

					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							disabled={!server || retrying}
							data-qa-id="moved-to-v2-retry"
							className="sm:mr-auto"
							onClick={() => void retry()}
						>
							{retrying ? (
								<Spinner data-icon="inline-start" aria-hidden="true" />
							) : (
								<RotateCwIcon data-icon="inline-start" aria-hidden="true" />
							)}
							{retrying ? "Checking…" : "Try again"}
						</Button>
						{updateState?.status === "downloaded" ? (
							<Button
								type="button"
								disabled={updatePending}
								data-qa-id="moved-to-v2-update-install"
								onClick={() => setConfirmOpen(true)}
							>
								{updatePending ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
								Restart to update
							</Button>
						) : downloadUrl ? (
							<Button
								type="button"
								data-qa-id="moved-to-v2-update-download"
								onClick={() => void openDownload(downloadUrl)}
							>
								<DownloadIcon data-icon="inline-start" aria-hidden="true" />
								Download Kilo Desktop V2
							</Button>
						) : manualDownloadFallback ? (
							<>
								{updateState?.enabled ? (
									<Button
										type="button"
										variant="outline"
										disabled={updateBusy}
										data-qa-id="moved-to-v2-update-check"
										onClick={() => void checkForUpdates()}
									>
										{updateBusy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
										{getUpdateCheckLabel(updateState, updatePending)}
									</Button>
								) : null}
								<ExternalLink
									href={STABLE_DOWNLOADS_URL}
									onOpen={(url) => void openDownload(url)}
									className={buttonVariants()}
									data-qa-id="moved-to-v2-update-download"
								>
									<DownloadIcon data-icon="inline-start" aria-hidden="true" />
									Download Kilo Desktop V2
								</ExternalLink>
							</>
						) : (
							<Button
								type="button"
								disabled={updateBusy}
								data-qa-id="moved-to-v2-update-check"
								onClick={() => void checkForUpdates()}
							>
								{updateBusy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
								{getUpdateCheckLabel(updateState, updatePending)}
							</Button>
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{updateState ? (
				<InstallUpdateDialog
					open={confirmOpen}
					state={updateState}
					onOpenChange={setConfirmOpen}
					onConfirm={() => {
						setConfirmOpen(false);
						void installUpdate();
					}}
				/>
			) : null}
		</>
	);
}

function getUpdateStatusMessage(state: UpdaterState): string | null {
	const targetVersion = state.downloadedVersion ?? state.availableVersion;
	switch (state.status) {
		case "checking":
			return "Checking for a newer version…";
		case "downloading":
			return targetVersion ? `Downloading version ${targetVersion}…` : "Downloading update…";
		case "downloaded":
			return targetVersion
				? `Version ${targetVersion} is ready to install.`
				: "An update is ready to install.";
		case "available":
			return `${updateAvailableLabel(state)}.`;
		case "up-to-date": {
			const stableVersion = awaitedStableVersion(state);
			return stableVersion
				? `Waiting for Stable ${stableVersion} or later.`
				: "No newer version is available yet.";
		}
		case "error":
			return state.message ?? "Could not check for updates.";
		case "idle":
		case "disabled":
			return null;
	}
}

function getUpdateCheckLabel(state: UpdaterState, pending: boolean): string {
	if (pending || state.status === "checking") return "Checking…";
	if (state.status === "downloading") return "Downloading…";
	return "Check for updates";
}
