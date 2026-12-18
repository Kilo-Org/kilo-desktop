import { useRef, useState, type ReactNode } from "react";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { ChevronUpIcon, CircleArrowUpIcon, RotateCwIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { cn } from "@kilo-desktop/ui/lib/utils";
import type { UpdaterState } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";

import { Navigation } from "../../contracts";
import { formatReleaseVersion } from "./formatReleaseNotes";
import { useOpenDownload } from "./useOpenDownload";
import { useUpdates, type Updates } from "./useUpdates";
import { hasVisibleReleaseNotes, ReleaseNotesList } from "./ReleaseNotesList";
import {
	getInstallConfirmationMessage,
	updateAvailableLabel,
	updateReadyLabel,
} from "./updateActions";

const ABOUT_SETTINGS_SECTION = "kilo.shell/about";

function waitForPaint(): Promise<void> {
	return new Promise((resolve) => {
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
	});
}

/**
 * The sidebar's update card: a two-line card above the account row so narrow
 * sidebars keep the heading and action button readable without crowding.
 * Clicking its label opens a floating release-notes popover above the card so
 * the session list behind it never shifts.
 */
export function SidebarUpdatePill() {
	const updates = useUpdates();
	const state = updates?.state;
	if (!updates || !state) return null;
	if (state.status === "downloaded") return <RestartToUpdatePill updates={updates} state={state} />;
	if (state.status === "available" && state.downloadUrl) {
		return <UpdateAvailablePill state={state} downloadUrl={state.downloadUrl} />;
	}
	return null;
}

function RestartToUpdatePill({ updates, state }: { updates: Updates; state: UpdaterState }) {
	const [installing, setInstalling] = useState(false);
	const label = updateReadyLabel(state);
	const install = async () => {
		if (installing) return;
		if (!globalThis.confirm(getInstallConfirmationMessage(state, navigator.platform))) return;
		setInstalling(true);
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
		setInstalling(false);
	};

	return (
		<UpdateNoticeBar
			state={state}
			label={label}
			heading="Update ready"
			accessibleAction="Restart to update"
			buttonLabel={installing ? "Restarting…" : "Restart"}
			statusDotClass="bg-success"
			disabled={installing}
			icon={
				<RotateCwIcon
					className={cn("size-3", installing && "animate-spin [animation-duration:700ms]")}
					aria-hidden="true"
				/>
			}
			qaId="update-ready-pill"
			targetVersion={state.downloadedVersion ?? state.availableVersion}
			onClick={() => void install()}
		/>
	);
}

/**
 * Points to About, which owns the download, rather than downloading from the
 * sidebar; where there is no settings page to open, opens the download itself.
 */
function UpdateAvailablePill({ state, downloadUrl }: { state: UpdaterState; downloadUrl: string }) {
	const navigation = useDomainObject(Navigation);
	const openDownload = useOpenDownload();
	return (
		<UpdateNoticeBar
			state={state}
			label={updateAvailableLabel(state)}
			heading="Update available"
			accessibleAction="Update available"
			buttonLabel="Update"
			statusDotClass="bg-info"
			icon={<CircleArrowUpIcon className="size-3" aria-hidden="true" />}
			qaId="update-available-pill"
			targetVersion={state.availableVersion}
			onClick={() => {
				if (!navigation) {
					void openDownload(downloadUrl);
					return;
				}
				void navigation.methods
					.openSettings({ section: ABOUT_SETTINGS_SECTION })
					.catch(() => openDownload(downloadUrl));
			}}
		/>
	);
}

function UpdateNoticeBar(props: {
	state: UpdaterState;
	label: string;
	heading: string;
	accessibleAction: string;
	buttonLabel: string;
	statusDotClass: string;
	disabled?: boolean;
	icon: ReactNode;
	qaId: string;
	targetVersion: string | null;
	onClick: () => void;
}) {
	const cardRef = useRef<HTMLDivElement>(null);
	const popoverActionsRef = useRef<PopoverPrimitive.Root.Actions | null>(null);
	const pendingActionRef = useRef(false);
	const { state, label } = props;
	const hasNotes = state.releaseNotes.some(hasVisibleReleaseNotes);
	const versionInfo = formatReleaseVersion(props.targetVersion);

	const handleActionClick = () => {
		if (pendingActionRef.current) return;
		if (!document.querySelector("[data-qa-id='update-notes-popover']")) {
			props.onClick();
			return;
		}
		// Unmount any open or closing popover before a blocking native confirm() opens.
		pendingActionRef.current = true;
		popoverActionsRef.current?.close();
		popoverActionsRef.current?.unmount();
		void waitForPaint().then(() => {
			pendingActionRef.current = false;
			props.onClick();
		});
	};

	const headingContent = (
		<>
			<span
				aria-hidden="true"
				className={cn("size-1.5 shrink-0 rounded-full", props.statusDotClass)}
			/>
			<span className="font-heading text-foreground truncate text-xs font-semibold tracking-tight">
				{props.heading}
			</span>
		</>
	);

	return (
		<div
			ref={cardRef}
			data-qa-id="update-notice-card"
			className="bg-foreground/[0.045] dark:bg-foreground/[0.055] text-foreground flex origin-bottom flex-col gap-1.5 rounded-xl p-1.5 transition-[opacity,transform] duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-opacity motion-reduce:duration-150 starting:translate-y-1 starting:scale-[0.97] starting:opacity-0 motion-reduce:starting:translate-y-0 motion-reduce:starting:scale-100"
		>
			{hasNotes ? (
				<Popover actionsRef={popoverActionsRef}>
					<PopoverTrigger
						render={
							<button
								type="button"
								data-qa-id="update-notes-toggle"
								aria-label={`Toggle release notes for ${props.heading}`}
								className="group focus-visible:ring-ring/50 hover:bg-foreground/[0.05] dark:hover:bg-foreground/[0.06] flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-left transition-[background-color,transform] duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:ring-2 focus-visible:outline-none active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
							>
								{headingContent}
								<ChevronUpIcon
									aria-hidden="true"
									className="text-muted-foreground ml-auto size-3.5 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[popup-open]:rotate-180 motion-reduce:transition-none"
								/>
							</button>
						}
					/>
					<PopoverContent
						side="top"
						align="start"
						sideOffset={8}
						anchor={cardRef}
						initialFocus={false}
						data-qa-id="update-notes-popover"
						className="flex max-h-[min(26rem,calc(100dvh-6rem))] w-[max(var(--anchor-width),22rem)] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-3.5"
					>
						{versionInfo ? (
							<div className="text-muted-foreground mb-2.5 flex items-center justify-between gap-2 text-xs">
								<span className="font-medium">What&apos;s new</span>
								<span className="flex items-center gap-1">
									<code title={versionInfo.full} className="font-mono tabular-nums">
										{versionInfo.label}
									</code>
									{versionInfo.channel ? (
										<>
											<span aria-hidden="true">·</span>
											<span>{versionInfo.channel}</span>
										</>
									) : null}
								</span>
							</div>
						) : null}
						<div className="scroll-fade-y min-h-0 flex-1 overflow-y-auto pr-0.5">
							<ReleaseNotesList notes={state.releaseNotes} mergeReleases />
						</div>
					</PopoverContent>
				</Popover>
			) : (
				<div className="flex h-6 w-full min-w-0 items-center gap-1.5 px-2">{headingContent}</div>
			)}

			<button
				type="button"
				disabled={props.disabled}
				aria-label={`${props.accessibleAction}: ${label}`}
				data-qa-id={props.qaId}
				className="bg-primary-soft text-primary-soft-foreground focus-visible:ring-ring/50 flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-[background-color,transform] duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-[color-mix(in_oklch,var(--primary-soft),var(--foreground)_6%)] focus-visible:ring-2 focus-visible:outline-none active:scale-[0.97] disabled:pointer-events-none disabled:opacity-60 motion-reduce:transition-colors motion-reduce:active:scale-100"
				onClick={handleActionClick}
			>
				<span className="shrink-0 opacity-85">{props.icon}</span>
				<span>{props.buttonLabel}</span>
			</button>
		</div>
	);
}
