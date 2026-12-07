import { useContext, useId, useState } from "react";
import type { PartState } from "@assistant-ui/react";
import { QueryClientContext } from "@tanstack/react-query";
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats, type ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { useChatServices } from "../runtime/chat-connection";
import type { ChatMirrorServices } from "../runtime/chat-mirror";
import { useOptionalOpenCodeSession } from "../runtime/use-optional-opencode-runtime-extras";
import { useSubagentActivity } from "../subagents/SubagentActivityContext";
import {
	childSessionIdForToolCall,
	delegationStatus,
	isActiveSubagentStatus,
	type SubagentDisplayStatus,
} from "../subagents/subagent-state";
import { useOpenSubagentPane } from "../subagents/use-open-subagent-pane";
import { isDelegationTool } from "../tools/tool-categories";
import { unwrapTaskOutput } from "../tools/tool-ui-shared";
import { teamColors, teamRootOf, WORKER_COLORS } from "./swarm-colors";
import { AgentAvatar } from "./swarm-parts";
import { firstLine } from "./swarm-summary";
import { displayTitle, swarmTeam, type MemberState, type TeamMember } from "./swarm-team";
import { useAgentActivity } from "./use-agent-activity";

/** Rows shown before the rest fold into "+N more". */
export const MAX_LITE_SUBAGENT_ROWS = 4;

/** One `task` call of a delegation run, as the parent's message has it. */
export interface LiteDelegation {
	readonly toolCallId: string;
	readonly childSessionId: string | undefined;
	/** The delegation's description, for a subagent kilo.core doesn't list (yet). */
	readonly title: string;
	readonly toolStatus: { readonly type: string; readonly reason?: string } | undefined;
	/** The call's result: the subagent's final answer once it finished. */
	readonly result: unknown;
	readonly error: string | undefined;
}

const NO_CHATS: Readonly<Record<string, ChatSummary>> = {};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;

const singleLine = (value: unknown) =>
	typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

/** The group's `task` calls, in delegation order. */
export function liteDelegations(
	parts: readonly PartState[],
	indices: readonly number[],
	originalParts: unknown,
): LiteDelegation[] {
	return indices.flatMap((index): LiteDelegation[] => {
		const part = parts[index];
		if (part?.type !== "tool-call" || !isDelegationTool(part.toolName)) return [];
		const args = asRecord(part.args);
		const status = part.status as { type: string; reason?: string; error?: unknown } | undefined;
		const error = singleLine(status?.error) || undefined;
		return [
			{
				toolCallId: part.toolCallId,
				childSessionId: childSessionIdForToolCall(originalParts, part.toolCallId),
				title: singleLine(args?.description) || singleLine(args?.prompt) || "Subagent",
				toolStatus: status,
				result: part.result,
				error,
			},
		];
	});
}

const MEMBER_STATUS: Partial<Record<MemberState, SubagentDisplayStatus>> = {
	working: "working",
	retrying: "working",
	done: "done",
	failed: "failed",
	cancelled: "cancelled",
	stopped: "cancelled",
};

/** What kilo.core says about the worker, for a child session the transcript hasn't loaded. */
const memberStatus = (member: TeamMember | undefined): SubagentDisplayStatus | undefined =>
	member?.needsYou ? "waiting" : member ? MEMBER_STATUS[member.state] : undefined;

/** A result's text: Kilo's `<task_result>` body, from the output string or record. */
function resultText(result: unknown): string {
	const raw =
		typeof result === "string"
			? result
			: typeof asRecord(result)?.output === "string"
				? (asRecord(result)!.output as string)
				: "";
	return firstLine(unwrapTaskOutput(raw));
}

interface Row {
	readonly delegation: LiteDelegation;
	readonly name: string;
	readonly color: string;
	readonly status: SubagentDisplayStatus;
	readonly member: TeamMember | undefined;
	readonly chat: ChatSummary | undefined;
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

function countsLabel(rows: readonly Row[]): string {
	const working = rows.filter((row) => row.status === "working").length;
	const waiting = rows.filter((row) => row.status === "waiting").length;
	const done = rows.length - working - waiting;
	return [
		...(working > 0 ? [`${working} working`] : []),
		...(waiting > 0 ? [`${waiting} needs you`] : []),
		...(done > 0 ? [`${done} done`] : []),
	].join(" · ");
}

/**
 * Subagents in the reply while the Swarm Board is off: who the assistant
 * delegated to, each one's current step or outcome, and a way into each
 * one's pane. No board, posts or live state beyond the rows themselves.
 * Colours and names come from kilo.core's chats, so a worker keeps the
 * monster the board would give it.
 */
export function LiteSubagents({
	delegations,
}: {
	readonly delegations: readonly LiteDelegation[];
}) {
	const [open, setOpen] = useState(true);
	const [showAll, setShowAll] = useState(false);
	const listId = useId();
	const { activityByToolCallId } = useSubagentActivity();
	const chats =
		useDomainObjectState(Chats, (state: DomainObjectState<typeof Chats>) => state.chats) ??
		NO_CHATS;
	const sessionId = useOptionalOpenCodeSession()?.id;
	const openPane = useOpenSubagentPane();
	const services = useMirrorServices();
	if (delegations.length === 0) return null;

	const rootChatId = sessionId ? teamRootOf(sessionId, chats) : undefined;
	const team = rootChatId ? swarmTeam(rootChatId, chats, []) : [];
	const colors = rootChatId ? teamColors(rootChatId, chats, []) : new Map<string, string>();
	const rows = delegations.map((delegation, index): Row => {
		const activity = activityByToolCallId.get(delegation.toolCallId);
		const childSessionId = activity?.childSessionId ?? delegation.childSessionId;
		const member = childSessionId
			? team.find((candidate) => candidate.chatId === childSessionId)
			: undefined;
		const chat = childSessionId ? chats[childSessionId] : undefined;
		return {
			delegation: { ...delegation, childSessionId },
			name: member?.title ?? (chat ? displayTitle(chat.title) : delegation.title),
			color:
				(childSessionId ? colors.get(childSessionId) : undefined) ??
				WORKER_COLORS[index % WORKER_COLORS.length]!,
			status: delegationStatus(activity?.status ?? memberStatus(member), delegation.toolStatus),
			member,
			chat,
		};
	});
	const hidden = showAll ? 0 : Math.max(0, rows.length - MAX_LITE_SUBAGENT_ROWS);
	const visible = hidden > 0 ? rows.slice(0, MAX_LITE_SUBAGENT_ROWS) : rows;
	const counts = countsLabel(rows);

	return (
		<div data-qa-id="kilo-lite-subagents" className="flex flex-col py-1 text-[13px] leading-4">
			<button
				type="button"
				className="focus-visible:ring-ring/50 hover:text-foreground flex max-w-full items-center gap-1 self-start rounded-sm py-1 text-start outline-none focus-visible:ring-2"
				aria-expanded={open}
				aria-controls={listId}
				onClick={() => setOpen(!open)}
				data-qa-id="kilo-lite-subagents-toggle"
			>
				<span className="min-w-0 truncate">
					<span className="text-muted-foreground">Delegated to </span>
					<span className="text-foreground font-medium">{plural(rows.length, "subagent")}</span>
					{counts ? <span className="text-muted-foreground"> · {counts}</span> : null}
				</span>
				<ChevronDownIcon
					aria-hidden
					className={cn(
						"text-muted-foreground size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
						!open && "-rotate-90",
					)}
				/>
			</button>
			{open ? (
				<ul
					id={listId}
					aria-label="Subagents"
					className="border-border ms-1.5 mt-0.5 flex flex-col border-s ps-3"
				>
					{visible.map((row) => (
						<LiteSubagentRow
							key={row.delegation.toolCallId}
							row={row}
							services={services}
							onOpen={
								openPane && row.delegation.childSessionId
									? () => openPane(row.delegation.childSessionId!, row.name, sessionId)
									: undefined
							}
						/>
					))}
					{hidden > 0 ? (
						<li className="flex h-[34px] items-center">
							<button
								type="button"
								className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 ms-9 rounded-sm outline-none focus-visible:ring-2"
								onClick={() => setShowAll(true)}
								data-qa-id="kilo-lite-subagents-more"
							>
								+{hidden} more
							</button>
						</li>
					) : null}
				</ul>
			) : null}
		</div>
	);
}

/** The services a worker's activity is read with, where the transcript has them. */
function useMirrorServices(): ChatMirrorServices | null {
	const chat = useChatServices();
	const queries = useContext(QueryClientContext);
	return chat && queries ? { chat, queries } : null;
}

function LiteSubagentRow({
	row,
	services,
	onOpen,
}: {
	readonly row: Row;
	readonly services: ChatMirrorServices | null;
	readonly onOpen: (() => void) | undefined;
}) {
	const { name, color, status } = row;
	const active = isActiveSubagentStatus(status);
	const childSessionId = row.delegation.childSessionId;
	return (
		<li
			className="flex h-[34px] min-w-0 items-center gap-2"
			data-qa-id="kilo-lite-subagent"
			data-status={status}
		>
			<button
				type="button"
				tabIndex={-1}
				className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch text-start disabled:cursor-default"
				disabled={!onOpen}
				onClick={onOpen}
			>
				<AgentAvatar name={name} color={color} size="sm" done={!active} className="shrink-0" />
				<span className="text-foreground w-[90px] shrink-0 truncate font-medium">{name}</span>
				<span
					className="text-muted-foreground min-w-0 flex-1 truncate"
					data-qa-id="kilo-lite-subagent-activity"
				>
					{status === "working" && services && childSessionId ? (
						<WorkingLine services={services} chatId={childSessionId} chat={row.chat} />
					) : (
						statusLine(row)
					)}
				</span>
			</button>
			{onOpen ? (
				<Button
					variant="ghost"
					size="icon-xs"
					className="text-muted-foreground shrink-0"
					aria-label={`Open ${name}`}
					onClick={onOpen}
					data-qa-id="kilo-lite-subagent-open"
				>
					<ArrowUpRightIcon aria-hidden className="size-3.5" />
				</Button>
			) : null}
		</li>
	);
}

function statusLine(row: Row): string {
	switch (row.status) {
		case "working":
			return "Thinking";
		case "waiting":
			return "Needs you";
		case "failed": {
			const error = firstLine(row.member?.error ?? row.delegation.error ?? "");
			return error ? `Failed · ${error}` : "Failed";
		}
		case "cancelled":
			return "Stopped";
		case "done": {
			const result = resultText(row.delegation.result);
			return result ? `Done · ${result}` : "Done";
		}
	}
}

/** A working subagent's current step, read from its chat. */
function WorkingLine({
	services,
	chatId,
	chat,
}: {
	readonly services: ChatMirrorServices;
	readonly chatId: string;
	readonly chat: ChatSummary | undefined;
}) {
	const activity = useAgentActivity(services, chatId, {
		...(chat?.directory ? { directory: chat.directory } : {}),
		...(chat?.updatedAt !== undefined ? { updatedAt: chat.updatedAt } : {}),
	});
	return <>{activity?.now ?? "Thinking"}</>;
}
