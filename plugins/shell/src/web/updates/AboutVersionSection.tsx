import { useState } from "react";
import { DownloadIcon } from "lucide-react";

import { useContextKey } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { FieldLegend, FieldSet } from "@kilo-desktop/ui/components/field";
import {
	SUMMARY_CARD_DETAIL,
	SUMMARY_CARD_SURFACE,
	SummaryCard,
} from "@kilo-desktop/ui/components/summary-card";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import type { UpdaterState as DesktopUpdateState } from "@kilo-desktop/kernel";

import { UPDATE_TRACK_SWITCHER_FLAG } from "../../contracts";
import { awaitedStableVersion, STABLE_DOWNLOADS_URL } from "./awaitingStable";
import { InstallUpdateDialog } from "./InstallUpdateDialog";
import { hasVisibleReleaseNotes, ReleaseNotesList } from "./ReleaseNotesList";
import { updateAvailableLabel } from "./updateActions";
import { SwitchToPreviewDialog } from "./SwitchToPreviewDialog";
import { useOpenDownload } from "./useOpenDownload";
import { useUpdates } from "./useUpdates";

/** One width for the update action and the track select, so they line up and labels don't resize them. */
const ACTION_WIDTH = "w-36";
/** A note under the track row, tucked up against the row's description. */
const TRACK_NOTE_CLASS = "-mt-1.5 line-clamp-none px-4 pb-3.5 text-xs";

/**
 * Settings → About's top block, contributed to `kilo.shell/about-section`:
 * the version, the update check, install or download (where the app can't
 * install updates itself), the update track (behind its
 * flag; moving from Stable to Preview is confirmed first) and the release
 * notes worth reading.
 */
export function AboutVersionSection() {
	const updates = useUpdates();
	const canSwitchTrack = useContextKey(`kernel/flag:${UPDATE_TRACK_SWITCHER_FLAG}`);
	const state = updates?.state;
	const releaseNotesVersion =
		state?.downloadedVersion ??
		state?.availableVersion ??
		state?.releaseNotes.find(hasVisibleReleaseNotes)?.version;
	const [pending, setPending] = useState(false);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [confirmPreviewOpen, setConfirmPreviewOpen] = useState(false);
	const openDownload = useOpenDownload();
	const downloadUrl = state?.status === "available" ? state.downloadUrl : null;
	const updateBusy = pending || state?.status === "checking" || state?.status === "downloading";
	const stableVersion = state ? awaitedStableVersion(state) : null;
	// Moving onto Preview can't be walked back (the updater never downgrades), so
	// the track row says so on every combination except a Preview build that has
	// already chosen Stable, which gets the awaiting-Stable note instead.
	const showPreviewNote =
		state?.enabled && !(state.installedTrack === "preview" && state.track === "stable");

	const check = async () => {
		if (!updates || pending) return;
		setPending(true);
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
		setPending(false);
	};

	const requestTrack = (track: string | null) => {
		if (!track || track === state?.track) return;
		if (state?.track === "stable" && track === "preview") {
			setConfirmPreviewOpen(true);
			return;
		}
		void setTrack(track);
	};

	const setTrack = async (track: string) => {
		if (!updates || pending || track === state?.track) return;
		setPending(true);
		try {
			const result = await updates.setTrack(track);
			if (!result.accepted) {
				toast.error("Could not change update track", {
					description: result.state.message ?? "The update track could not be changed.",
				});
			}
		} catch (error) {
			toast.error("Could not change update track", {
				description: error instanceof Error ? error.message : "An unexpected error occurred.",
			});
		}
		setPending(false);
	};

	const install = async () => {
		if (!updates || !state) return;
		try {
			const result = await updates.install();
			if (!result.accepted || result.state.message) {
				toast.error("Could not install update", {
					description: result.state.message ?? undefined,
				});
			}
		} catch (error) {
			toast.error("Could not install update", {
				description: error instanceof Error ? error.message : "An unexpected error occurred.",
			});
		}
	};

	return (
		<>
			<section className={SUMMARY_CARD_SURFACE} data-qa-id="about-version">
				<div>
					<SummaryCard.Row>
						<SummaryCard.Content>
							<SummaryCard.Title>
								Version
								{state ? (
									<code className="text-muted-foreground text-xs font-medium">
										{state.currentVersion}
									</code>
								) : (
									<SkeletonText className="w-12 text-xs" />
								)}
							</SummaryCard.Title>
							{state ? (
								<SummaryCard.Description data-qa-id="update-status-message">
									{getUpdateDescription(state)}
								</SummaryCard.Description>
							) : (
								<SummaryCard.Description
									role="status"
									aria-busy="true"
									aria-label="Loading update information"
									data-qa-id="update-status-message"
								>
									<SkeletonText className="w-56" />
								</SummaryCard.Description>
							)}
						</SummaryCard.Content>
						<SummaryCard.Actions>
							{state?.status === "downloaded" ? (
								<Button
									className={ACTION_WIDTH}
									data-qa-id="update-install"
									onClick={() => setConfirmOpen(true)}
								>
									Restart to update
								</Button>
							) : downloadUrl ? (
								<Button
									className={ACTION_WIDTH}
									data-qa-id="update-download"
									onClick={() => void openDownload(downloadUrl)}
								>
									<DownloadIcon data-icon="inline-start" aria-hidden="true" />
									Download
								</Button>
							) : (
								<Button
									variant="secondary"
									className={ACTION_WIDTH}
									disabled={!state?.enabled || updateBusy}
									data-qa-id="update-check"
									onClick={() => void check()}
								>
									{pending || state?.status === "checking" || state?.status === "downloading" ? (
										<Spinner data-icon="inline-start" aria-hidden="true" />
									) : null}
									{getUpdateButtonLabel(state, pending)}
								</Button>
							)}
						</SummaryCard.Actions>
					</SummaryCard.Row>
				</div>
				{canSwitchTrack ? (
					<div>
						<SummaryCard.Row>
							<SummaryCard.Content>
								<SummaryCard.Title>
									<label htmlFor="update-track">Update track</label>
								</SummaryCard.Title>
								<SummaryCard.Description>
									Use stable releases or preview builds.
								</SummaryCard.Description>
							</SummaryCard.Content>
							<SummaryCard.Actions>
								<Select
									value={state?.track ?? "preview"}
									items={[
										{ value: "stable", label: "Stable" },
										{ value: "preview", label: "Preview" },
									]}
									onValueChange={requestTrack}
								>
									<SelectTrigger
										id="update-track"
										variant="secondary"
										aria-label="Update track"
										className={ACTION_WIDTH}
										disabled={!state?.enabled || updateBusy || state?.status === "downloaded"}
										data-qa-id="update-track"
									>
										{state ? <SelectValue /> : <SkeletonText className="w-14" />}
									</SelectTrigger>
									<SelectContent align="end">
										<SelectGroup>
											<SelectItem value="stable" data-qa-id="update-track-stable">
												Stable
											</SelectItem>
											<SelectItem value="preview" data-qa-id="update-track-preview">
												Preview
											</SelectItem>
										</SelectGroup>
									</SelectContent>
								</Select>
							</SummaryCard.Actions>
						</SummaryCard.Row>
						{/* Below the row, not inside it, so the select keeps its place as these come and go. */}
						{showPreviewNote ? (
							<SummaryCard.Description
								className={TRACK_NOTE_CLASS}
								data-qa-id="update-track-preview-note"
							>
								Preview gets new features early. Once you're on a Preview build, switching back to
								Stable waits for the next Stable release.
							</SummaryCard.Description>
						) : null}
						{stableVersion ? (
							<SummaryCard.Description
								className={TRACK_NOTE_CLASS}
								data-qa-id="update-track-awaiting-stable"
							>
								You're on a Preview build. You'll be offered Stable {stableVersion} or later once
								it's released. To use the current Stable now,{" "}
								<ExternalLink
									href={STABLE_DOWNLOADS_URL}
									onOpen={(url) => void openDownload(url)}
									data-qa-id="update-track-download-stable"
								>
									download it
								</ExternalLink>{" "}
								and install it manually.
							</SummaryCard.Description>
						) : null}
					</div>
				) : null}

				{state?.releaseNotes.some(hasVisibleReleaseNotes) ? (
					// Native fieldsets paint their border and background from the legend's
					// midline, so the surface lives on this wrapper instead.
					<div className={SUMMARY_CARD_DETAIL}>
						<FieldSet className="gap-2.5" data-qa-id="update-release-notes">
							<FieldLegend variant="label" className="mb-0 flex items-baseline gap-2">
								What's changed
								<code className="text-muted-foreground text-xs font-medium">
									{releaseNotesVersion}
								</code>
							</FieldLegend>
							<div className="scroll-fade-y max-h-64 min-h-0 overflow-y-auto">
								<ReleaseNotesList notes={state.releaseNotes} targetVersion={releaseNotesVersion} />
							</div>
						</FieldSet>
					</div>
				) : null}
			</section>
			{state ? (
				<InstallUpdateDialog
					open={confirmOpen}
					onOpenChange={setConfirmOpen}
					state={state}
					onConfirm={() => {
						setConfirmOpen(false);
						void install();
					}}
				/>
			) : null}
			<SwitchToPreviewDialog
				open={confirmPreviewOpen}
				onOpenChange={setConfirmPreviewOpen}
				onConfirm={() => {
					setConfirmPreviewOpen(false);
					void setTrack("preview");
				}}
			/>
		</>
	);
}

function getUpdateDescription(state: DesktopUpdateState): string {
	const targetVersion = state.downloadedVersion ?? state.availableVersion;
	switch (state.status) {
		case "disabled":
		case "error":
			return state.message ?? "Updates are unavailable.";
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
			return stableVersion ? `Waiting for Stable ${stableVersion} or later.` : "You're up to date.";
		}
		case "idle":
			return "Current version of the application.";
	}
}

function getUpdateButtonLabel(
	state: DesktopUpdateState | null | undefined,
	pending: boolean,
): string {
	if (pending || state?.status === "checking") return "Checking…";
	if (state?.status === "downloading") return "Downloading…";
	return "Check for updates";
}
