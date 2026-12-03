import { CheckIcon } from "lucide-react";
import { useEffect, useState } from "react";

import type { DomainObjectHandle, DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Chats,
	Swarm,
	type BackgroundJob,
	type SwarmTeam,
} from "@kilo-desktop/plugin-core/contracts";
import { Panes } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { teamColors, teamRootOf } from "./swarm-colors";
import { AgentAvatar } from "./swarm-parts";
import { openSwarmBoardPane } from "./swarm-pane-actions";
import { displayTitle, rosterTeam, swarmTeam, type TeamMember } from "./swarm-team";
import { duration, useNow } from "./swarm-time";

const selectChats = (state: DomainObjectState<typeof Chats>) => state.chats;

/** What the worker's team reads from Kilo: its roster and the root's background jobs. */
interface TeamReads {
	readonly roster: SwarmTeam | null;
	readonly jobs: readonly BackgroundJob[];
}

const NO_READS: TeamReads = { roster: null, jobs: [] };

/**
 * A worker's team, color, title, whether it works and its member of the
 * team, as its team's board shows them: from kilo.core's chats and, for
 * workers it doesn't list yet, Kilo's roster of the team its pane names
 * (`parentHint`).
 */
export function useWorker(childChatId: string | undefined, parentHint: string | null) {
	const chats = useDomainObjectState(Chats, selectChats);
	const swarm = useDomainObject(Swarm);
	const known = childChatId ? chats?.[childChatId] : undefined;
	const root = known?.parentId && chats ? teamRootOf(childChatId!, chats) : parentHint;
	const [reads, setReads] = useState<TeamReads>(NO_READS);
	const childStatus = known?.activity.status;
	useEffect(
		() => readRoster(swarm, root, childChatId, childStatus, setReads),
		[childChatId, childStatus, root, swarm],
	);
	if (!childChatId || !root || root === childChatId) return undefined;
	const { roster, jobs } = reads;
	const listed = roster?.members.find((candidate) => candidate.chatId === childChatId);
	if (!known && !listed) return undefined;
	const color = teamColors(root, chats ?? {}, roster?.members ?? []).get(childChatId);
	if (!color) return undefined;
	const working = known
		? known.activity.status !== "idle"
		: listed?.state === "running" || listed?.state === "busy" || listed?.state === "retry";
	const isChild = (candidate: TeamMember) => candidate.chatId === childChatId;
	const member =
		(roster ? rosterTeam(root, chats ?? {}, roster, jobs).find(isChild) : undefined) ??
		swarmTeam(root, chats ?? {}, jobs).find(isChild);
	return {
		root,
		rootTitle: chats?.[root]?.title,
		color,
		title: known?.title ?? listed?.title ?? "Subagent",
		working,
		member,
	};
}

/**
 * Reads Kilo's roster of the worker's team and the root's background jobs
 * until the returned cleanup runs. `_childStatus` re-runs it whenever the
 * worker's activity changes.
 */
function readRoster(
	swarm: DomainObjectHandle<typeof Swarm> | null,
	root: string | null,
	childChatId: string | undefined,
	_childStatus: string | undefined,
	onReads: (reads: TeamReads) => void,
): (() => void) | undefined {
	if (!swarm || !root || root === childChatId) return;
	let live = true;
	void Promise.all([
		swarm.methods.team({ chatId: root }).catch(() => null),
		swarm.methods.jobs({ chatId: root }).catch(() => []),
	]).then(([roster, jobs]) => {
		if (live) onReads({ roster, jobs });
	});
	return () => {
		live = false;
	};
}

export type WorkerStatus = "Working" | "Needs you" | "Failed" | "Done" | "Stopped";

/** The board's words for a member's state; a prompt waiting on the person wins over "busy". */
export function workerStatus(
	member: TeamMember | undefined,
	working: boolean,
): WorkerStatus | undefined {
	if (!member) return working ? "Working" : undefined;
	if (member.needsYou) return "Needs you";
	switch (member.state) {
		case "working":
		case "retrying":
			return "Working";
		case "failed":
			return "Failed";
		case "done":
			return "Done";
		case "cancelled":
		case "stopped":
			return "Stopped";
		default:
			return undefined;
	}
}

function WorkerStatusBadge({ status }: { readonly status: WorkerStatus }) {
	if (status === "Needs you") {
		return (
			<Badge
				variant="secondary"
				className="shrink-0 gap-1.5 text-xs font-medium"
				data-qa-id="subagent-pane-status"
				data-status={status}
			>
				<span aria-hidden className="bg-foreground size-1.5 rounded-full" />
				{status}
			</Badge>
		);
	}
	if (status === "Failed") {
		return (
			<Badge
				variant="destructive"
				className="shrink-0 text-xs font-medium"
				data-qa-id="subagent-pane-status"
				data-status={status}
			>
				{status}
			</Badge>
		);
	}
	if (status === "Working") {
		return (
			<Badge
				variant="ghost"
				className="text-foreground shrink-0 gap-1.5 px-1.5 text-xs font-normal"
				data-qa-id="subagent-pane-status"
				data-status={status}
			>
				<Spinner data-icon="inline-start" aria-hidden />
				{status}
			</Badge>
		);
	}
	return (
		<Badge
			variant="ghost"
			className="text-muted-foreground shrink-0 gap-1 px-1.5 text-xs font-normal"
			data-qa-id="subagent-pane-status"
			data-status={status}
		>
			{status === "Done" ? <CheckIcon data-icon="inline-start" /> : null}
			{status}
		</Badge>
	);
}

/** `<aiProviderId>/<modelId>` as the model alone: what follows the last slash. */
export function shortModel(model: string): string {
	return model.slice(model.lastIndexOf("/") + 1) || model;
}

/**
 * The top of a worker's pane: who it is, how it's doing, the team it's part of
 * (opening that team's Swarm Board), its model, how long it has run, and Stop
 * while a background job runs it. Two compact lines keep metadata readable
 * without truncation on narrow split panes.
 */
export function SubagentPaneHeader({
	workSessionId,
	childChatId,
	parentHint,
}: {
	readonly workSessionId: string;
	readonly childChatId: string | undefined;
	readonly parentHint: string | null;
}) {
	const worker = useWorker(childChatId, parentHint);
	const panes = useDomainObject(Panes);
	const swarm = useDomainObject(Swarm);
	const [stopping, setStopping] = useState<string | null>(null);
	const status = workerStatus(worker?.member, worker?.working ?? false);
	const now = useNow(status === "Working" ? 1_000 : 60_000);
	if (!worker) return null;
	const { member, root } = worker;
	const startedAt = member?.startedAt;
	const elapsed =
		startedAt !== undefined && startedAt > 0
			? duration((member?.completedAt ?? now) - startedAt)
			: undefined;
	const jobId = member?.jobId;
	const settled = status === "Done" || status === "Stopped";

	const openBoard = () => {
		if (!panes) return;
		void openSwarmBoardPane(panes, workSessionId, root).catch(() =>
			toast.error("Could not open the Swarm Board"),
		);
	};
	const stop = () => {
		if (!swarm || !jobId) return;
		setStopping(jobId);
		void swarm.methods
			.cancelJob({ chatId: root, jobId })
			.catch((error: unknown) =>
				toast.error("Could not stop the agent", {
					description: error instanceof Error && error.message ? error.message : undefined,
				}),
			)
			.finally(() => setStopping(null));
	};

	return (
		<header
			className="flex shrink-0 flex-col gap-1 border-b px-3 py-2"
			data-qa-id="subagent-pane-header"
			data-color={worker.color}
		>
			<div className="flex min-w-0 items-center gap-2">
				<AgentAvatar name={worker.title} color={worker.color} size="sm" done={settled} />
				<span className="text-foreground min-w-0 flex-1 truncate text-sm font-medium">
					{displayTitle(worker.title)}
				</span>
				{status ? <WorkerStatusBadge status={status} /> : null}
				{jobId && swarm ? (
					<Button
						variant="ghost"
						size="xs"
						className="shrink-0"
						onClick={stop}
						disabled={stopping === jobId}
						data-qa-id="subagent-pane-stop"
					>
						Stop
					</Button>
				) : null}
			</div>
			<div className="text-muted-foreground flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs">
				<span className="flex min-w-0 items-center gap-1">
					<span className="shrink-0 whitespace-nowrap">Part of</span>
					<Button
						variant="link"
						size="xs"
						className="text-muted-foreground hover:text-foreground h-auto min-w-0 justify-start px-0 text-xs font-normal"
						onClick={openBoard}
						disabled={!panes}
						title={
							worker.rootTitle
								? `Open Swarm Board for ${displayTitle(worker.rootTitle)}`
								: "Open the Swarm Board"
						}
						data-qa-id="subagent-pane-swarm-link"
					>
						<span className="truncate">
							{worker.rootTitle ? displayTitle(worker.rootTitle) : "the main chat"}
						</span>
					</Button>
				</span>
				{member?.model || elapsed ? (
					<span className="flex min-w-0 items-center gap-1.5">
						{member?.model ? (
							<span
								className="truncate font-mono text-[11px]"
								title={member.model}
								data-qa-id="subagent-pane-model"
							>
								{shortModel(member.model)}
							</span>
						) : null}
						{member?.model && elapsed ? <span aria-hidden>·</span> : null}
						{elapsed ? (
							<span className="shrink-0 tabular-nums" data-qa-id="subagent-pane-elapsed">
								{elapsed}
							</span>
						) : null}
					</span>
				) : null}
			</div>
		</header>
	);
}
