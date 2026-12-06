import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
	type HoverCardActions,
	type HoverCardHandle,
} from "@kilo-desktop/ui/components/hover-card";
import { CircleAlertIcon, FolderIcon, GitBranchIcon, GitForkIcon, MonitorIcon } from "lucide-react";
import type { FC, ReactElement, ReactNode, RefObject } from "react";

import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { type WorkSession, WorkSessionDecoration } from "../../contracts";

import { directoryBasename } from "../shared/directory";
import type { SessionActivity } from "./session-activity";
import { SessionRelativeTime } from "./session-row-display";

export type SessionRowHoverPayload = {
	readonly session: WorkSession;
	readonly title: string;
	readonly activity: SessionActivity | undefined;
	readonly locationLabel: string | null;
	readonly workspaceColor: string | undefined;
	/** The row card element to anchor against, so inner card padding does not shift the popup. */
	readonly anchor: RefObject<HTMLElement | null>;
};

type SessionRowHoverCardTriggerProps = {
	readonly handle: HoverCardHandle<SessionRowHoverPayload>;
	readonly payload: SessionRowHoverPayload;
	/** The row trigger; the shared card opens while it is hovered or focused. */
	readonly trigger: ReactElement;
};

export const SessionRowHoverCardTrigger: FC<SessionRowHoverCardTriggerProps> = ({
	handle,
	payload,
	trigger,
}) => (
	<HoverCardTrigger
		handle={handle}
		payload={payload}
		delay={600}
		closeDelay={150}
		render={trigger}
	/>
);

/**
 * Single shared hover card for the virtualized session list. Sharing one
 * `HoverCard` handle lets the card transition smoothly between rows without
 * restarting the hover delay or mounting a card root per row.
 */
export const SessionListHoverCard: FC<{
	readonly handle: HoverCardHandle<SessionRowHoverPayload>;
	readonly actionsRef: RefObject<HoverCardActions | null>;
}> = ({ handle, actionsRef }) => (
	<HoverCard handle={handle} actionsRef={actionsRef}>
		{({ payload }) =>
			payload ? (
				<HoverCardContent
					anchor={payload.anchor}
					side="right"
					align="start"
					alignOffset={0}
					sideOffset={6}
					data-qa-id="session-list-item-details"
					className="w-80 gap-3 p-3"
				>
					<SessionRowDetails {...payload} />
				</HoverCardContent>
			) : null
		}
	</HoverCard>
);

/**
 * The session's details on hover. `hover-branch` decorations (git's live
 * branch) take the place of the session's own branch line and `hover` ones
 * (git's pull request) follow the folder line; each renders its own line or
 * nothing. A chat's last failure shows until its next turn.
 */
const SessionRowDetails: FC<SessionRowHoverPayload> = ({
	session,
	title,
	activity,
	locationLabel,
	workspaceColor,
}) => {
	const decorations = useExtensions(WorkSessionDecoration);
	const directory = activity?.directory;
	const branch = activity?.branch;
	const isWorktree = branch !== undefined;
	const renderSlot = (slot: "hover" | "hover-branch") => {
		const contributions = decorations.filter((decoration) => decoration.metadata.slot === slot);
		if (contributions.length === 0) return null;
		return contributions.map((decoration) => (
			<RenderContribution
				key={decoration.key}
				contribution={decoration}
				props={{ workSession: session }}
			/>
		));
	};

	return (
		<>
			<div className="flex min-w-0 items-baseline gap-2">
				<span className="min-w-0 flex-1 truncate font-medium">{title}</span>
				{activity?.updatedAt !== undefined ? (
					<time
						dateTime={new Date(activity.updatedAt).toISOString()}
						title={new Date(activity.updatedAt).toLocaleString()}
						className="text-muted-foreground shrink-0 text-xs tabular-nums"
					>
						<SessionRelativeTime timestamp={activity.updatedAt} />
					</time>
				) : null}
			</div>
			<div className="flex min-w-0 flex-col gap-1.5 text-xs empty:hidden">
				{locationLabel ? (
					<SessionDetailItem
						icon={<FolderIcon aria-hidden {...(workspaceColor ? { color: workspaceColor } : {})} />}
					>
						{locationLabel}
					</SessionDetailItem>
				) : null}
				{renderSlot("hover-branch") ??
					(branch ? (
						<SessionDetailItem icon={<GitBranchIcon aria-hidden />}>{branch}</SessionDetailItem>
					) : null)}
				{directory ? (
					<SessionDetailItem
						icon={isWorktree ? <GitForkIcon aria-hidden /> : <MonitorIcon aria-hidden />}
					>
						{isWorktree ? directoryBasename(directory) : "Local"}
					</SessionDetailItem>
				) : null}
				{renderSlot("hover")}
				{activity?.lastError ? (
					<span data-qa-id="session-list-item-error" className="text-destructive">
						<SessionDetailItem icon={<CircleAlertIcon aria-hidden />}>
							{activity.lastError.message}
						</SessionDetailItem>
					</span>
				) : null}
			</div>
		</>
	);
};

const SessionDetailItem: FC<{ icon: ReactNode; children: ReactNode }> = ({ icon, children }) => (
	<span className="flex min-w-0 items-center gap-1.5">
		<span className="flex shrink-0 opacity-70 [&_svg]:size-3">{icon}</span>
		<span className="truncate">{children}</span>
	</span>
);
