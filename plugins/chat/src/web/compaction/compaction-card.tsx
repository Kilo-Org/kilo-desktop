import { useAuiState } from "@assistant-ui/react";
import { ChevronRightIcon, FoldVerticalIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { useIsInTurnWorkFold } from "../tools/turn-work-fold-context";

/** The data part the patched react-opencode projection makes of each compaction. */
export const COMPACTION_DATA_PART = "opencode-compaction";

type CompactionStatus = "running" | "complete" | "error" | "incomplete";

export interface CompactionData {
	readonly id: string;
	readonly auto: boolean;
	readonly overflow: boolean;
	readonly tailStartId?: string;
	readonly summaryText: string;
	readonly status: CompactionStatus;
	readonly createdAt?: number;
}

const KEPT_PREVIEW_LENGTH = 60;

const asRecord = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const asStatus = (value: unknown): CompactionStatus =>
	value === "running" || value === "error" || value === "incomplete" ? value : "complete";

/**
 * A compaction data part. The projection's card shape, or a bare `compaction`
 * part on an assistant message (`{ id, part }`), which says only why it ran.
 */
export function readCompactionData(data: unknown): CompactionData {
	const record = asRecord(data);
	const source = "part" in record ? asRecord(record.part) : record;
	const tailStartId = source.tailStartId ?? source.tail_start_id;
	return {
		id: typeof record.id === "string" ? record.id : "compaction",
		auto: source.auto === true,
		overflow: source.overflow === true,
		...(typeof tailStartId === "string" ? { tailStartId } : {}),
		summaryText: typeof record.summaryText === "string" ? record.summaryText : "",
		status: asStatus(record.status),
		...(typeof record.createdAt === "number" ? { createdAt: record.createdAt } : {}),
	};
}

type ThreadMessages = readonly {
	readonly id: string;
	readonly content: readonly { readonly type: string; readonly [key: string]: unknown }[];
}[];

/** The id of the latest overflow compaction in the transcript: only it shows the provider's message. */
function latestOverflowCompactionId(messages: ThreadMessages): string | undefined {
	let latest: { id: string; createdAt: number } | undefined;
	for (const message of messages) {
		for (const part of message.content) {
			if (part.type !== "data" || part.name !== COMPACTION_DATA_PART) continue;
			const compaction = readCompactionData(part.data);
			if (!compaction.overflow) continue;
			const createdAt = compaction.createdAt ?? 0;
			if (!latest || createdAt >= latest.createdAt) latest = { id: compaction.id, createdAt };
		}
	}
	return latest?.id;
}

/** The first words of the message the kept messages start at. */
function keptFromPreview(messages: ThreadMessages, messageId: string): string | undefined {
	const message = messages.find((candidate) => candidate.id === messageId);
	const text = message?.content.find((part) => part.type === "text")?.text;
	if (typeof text !== "string") return undefined;
	const line = text.trim().replace(/\s+/g, " ");
	if (!line) return undefined;
	return line.length > KEPT_PREVIEW_LENGTH ? `${line.slice(0, KEPT_PREVIEW_LENGTH - 1)}…` : line;
}

/** Why it ran, and only claims the summary exists once it does. */
function reasonText(compaction: CompactionData): string {
	const outcome =
		compaction.status === "complete"
			? "earlier messages were summarized"
			: "Kilo began summarizing earlier messages";
	if (compaction.overflow) {
		return `The model's context limit was reached, so the reply above was cut off and ${outcome}.`;
	}
	if (compaction.auto) return `The context was nearly full, so ${outcome} to make room.`;
	return `You compacted the conversation, so ${outcome}.`;
}

function titleText(status: CompactionStatus): string {
	if (status === "running") return "Summarizing conversation…";
	if (status === "error") return "Couldn't summarize the conversation";
	if (status === "incomplete") return "Summarization didn't finish";
	return "Conversation summarized";
}

function StatusIcon({ status }: { status: CompactionStatus }) {
	if (status === "running") return <Spinner className="size-3.5" />;
	if (status === "error") return <TriangleAlertIcon className="text-destructive size-3.5" />;
	if (status === "incomplete") {
		return <TriangleAlertIcon className="text-muted-foreground size-3.5" />;
	}
	return <FoldVerticalIcon className="text-muted-foreground size-3.5" />;
}

/**
 * One compaction: why it ran, what Kilo kept word for word, the provider's
 * overflow message when this app saw it, and the summary, folded. Inside a
 * settled turn's fold it renders nothing: the fold shows it below instead.
 */
export function CompactionCard({ data }: { data: unknown }) {
	const inTurnWorkFold = useIsInTurnWorkFold();
	const compaction = readCompactionData(data);
	const [open, setOpen] = useState(false);
	const chatId = useAuiState((s) => s.threadListItem.remoteId);
	const lastOverflow = useDomainObjectState(Chats, (state) =>
		chatId ? state.chats[chatId]?.activity.lastOverflow : undefined,
	);
	const isLatestOverflow = useAuiState(
		(s) => latestOverflowCompactionId(s.thread.messages as ThreadMessages) === compaction.id,
	);
	const keptFrom = useAuiState((s) =>
		compaction.tailStartId
			? keptFromPreview(s.thread.messages as ThreadMessages, compaction.tailStartId)
			: undefined,
	);
	if (inTurnWorkFold) return null;

	const overflowMessage =
		compaction.overflow &&
		isLatestOverflow &&
		lastOverflow &&
		(compaction.createdAt === undefined || lastOverflow.at <= compaction.createdAt)
			? lastOverflow.message
			: undefined;
	return (
		<section
			aria-label={titleText(compaction.status)}
			className="bg-muted/30 my-3 flex flex-col gap-1.5 rounded-lg border px-3 py-2 text-sm"
			data-qa-id="chat-compaction-card"
		>
			<div className="flex items-center gap-2 font-medium">
				<StatusIcon status={compaction.status} />
				{titleText(compaction.status)}
			</div>
			<p className="text-muted-foreground">{reasonText(compaction)}</p>
			{overflowMessage ? (
				<p className="text-muted-foreground font-mono text-xs break-words">{overflowMessage}</p>
			) : null}
			{compaction.tailStartId ? (
				<p className="text-muted-foreground">
					{keptFrom
						? `Recent messages since “${keptFrom}” were kept word for word.`
						: "Recent messages were kept word for word."}
				</p>
			) : null}
			{compaction.summaryText ? (
				<Collapsible open={open} onOpenChange={setOpen}>
					<CollapsibleTrigger
						className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs transition-colors"
						data-qa-id="chat-compaction-summary-toggle"
					>
						<ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} />
						{open ? "Hide summary" : "Show summary"}
					</CollapsibleTrigger>
					<CollapsibleContent className="data-closed:animate-collapsible-up data-open:animate-collapsible-down overflow-hidden">
						<MarkdownContent className="mt-2 border-t pt-2" text={compaction.summaryText} />
					</CollapsibleContent>
				</Collapsible>
			) : null}
		</section>
	);
}
