import { ChevronDownIcon, HashIcon, MessageCircleIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { Card } from "../contracts";
import { GithubItem } from "./GithubItem";
import { JiraIssue } from "./JiraIssue";
import { SlackMessage } from "./SlackMessage";
import { SourceLink } from "./SourceLink";
import { slackTimestamp, SourceMark, time } from "./Sources";

const VISIBLE_SOURCES = 3;
type Evidence = Card["evidence"][number];

function describe(item: Evidence) {
	const { url } = item;
	if (item.source === "slack") {
		const { message } = item;
		if (message?.url !== url) return null;
		const timestamp = slackTimestamp(url);
		return {
			reference: message.author,
			preview: `thread from ${message.author}`,
			icon: message.direct ? MessageCircleIcon : HashIcon,
			subtitle: message.conversation,
			avatar: message.avatar,
			time: timestamp === undefined ? undefined : time.format(timestamp),
			body: <SlackMessage message={message} />,
		};
	}
	if (item.source === "jira") {
		const key = url.split("/").at(-1)!;
		const { issue } = item;
		return {
			reference: key,
			subtitle: issue?.summary,
			body: issue && (issue.description || issue.status || issue.priority || issue.assignee) && (
				<JiraIssue issue={issue} />
			),
		};
	}
	const [owner, repo, , number] = url.split("/").slice(3);
	return {
		reference: `${owner}/${repo}`,
		number,
		subtitle: item.item?.title,
		body: item.item && <GithubItem item={item.item} />,
	};
}

function SourceRow({
	item,
	details,
	open,
	onOpenChange,
}: {
	readonly item: Evidence;
	readonly details: NonNullable<ReturnType<typeof describe>>;
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
}) {
	const { source, url } = item;
	const { reference, number, subtitle, icon: Icon, avatar, time, preview, body } = details;
	const name = number ? `${reference}#${number}` : reference;
	return (
		<Collapsible
			render={<li />}
			className="bg-foreground/5 hover:bg-foreground/8 rounded-lg"
			open={open}
			onOpenChange={onOpenChange}
		>
			<CollapsibleTrigger
				aria-label={`Preview ${preview ?? name}`}
				aria-description={subtitle}
				data-qa-id={`activity-preview-${source}`}
				className="focus-visible:ring-ring/50 flex w-full items-center gap-2.5 rounded-lg p-2 pr-3 outline-none focus-visible:ring-3"
			>
				<span className="relative flex size-6 shrink-0 items-center justify-center">
					{avatar && <img alt="" src={avatar} className="size-full rounded-lg object-cover" />}
					<SourceMark
						source={source}
						className={cn(
							avatar && "bg-card absolute -right-1 -bottom-1 size-4 rounded-full p-0.5",
						)}
					/>
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
					<span className="text-foreground flex min-w-0 font-semibold">
						<span className={cn(!open && "truncate")}>{reference}</span>
						{number && <span className="shrink-0">#{number}</span>}
					</span>
					{subtitle && (
						<span className="text-muted-foreground flex min-w-0 items-center gap-0.5 text-xs">
							{Icon && <Icon aria-hidden className="size-3 shrink-0" />}
							<span className={cn(!open && "truncate")}>{subtitle}</span>
							{time && <span className="ml-2 hidden shrink-0 tabular-nums @lg:inline">{time}</span>}
						</span>
					)}
				</span>
				<ChevronDownIcon
					aria-hidden
					className={cn("text-muted-foreground size-4 shrink-0", open && "rotate-180")}
				/>
			</CollapsibleTrigger>
			<CollapsibleContent>
				<div className="flex min-w-0 flex-col items-start gap-2 px-3 pb-2 @sm:pl-10.5">
					{time && <span className="text-muted-foreground text-xs @lg:hidden">{time}</span>}
					{body && (
						<div className="scroll-fade-y text-foreground/85 max-h-48 w-full overflow-y-auto overscroll-contain pr-2 wrap-anywhere select-text">
							{body}
						</div>
					)}
					<SourceLink source={source} url={url} />
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
}

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayWithYear = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	year: "numeric",
});
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function SlackReferences({ urls }: { readonly urls: string[] }) {
	const links = urls
		.map((url) => ({ url, timestamp: slackTimestamp(url) }))
		.sort((a, b) => (b.timestamp ?? -1) - (a.timestamp ?? -1));
	const days = new Map<string, typeof links>();
	const years = new Set(
		links.flatMap(({ timestamp }) =>
			timestamp === undefined ? [] : [new Date(timestamp).getFullYear()],
		),
	);
	const format = years.size > 1 ? dayWithYear : day;
	for (const link of links) {
		const label = link.timestamp === undefined ? "Undated" : format.format(link.timestamp);
		const entries = days.get(label);
		if (entries) entries.push(link);
		else days.set(label, [link]);
	}
	return (
		<div className="scroll-fade-y grid max-h-48 grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-1 overflow-y-auto overscroll-contain px-3 pb-2 @sm:pl-10.5">
			{Array.from(days, ([date, entries]) => (
				<div
					key={date}
					role="group"
					aria-label={date}
					className="col-span-full grid grid-cols-subgrid items-start"
				>
					<span className="text-muted-foreground min-w-14 shrink-0 text-xs leading-6">{date}</span>
					<div className="flex min-w-0 flex-wrap gap-1">
						{entries.map(({ url, timestamp }, index) => (
							<SourceLink
								key={url}
								source="slack"
								url={url}
								detail={timestamp === undefined ? `Message ${index + 1}` : clock.format(timestamp)}
							/>
						))}
					</div>
				</div>
			))}
		</div>
	);
}

export function TaskSources({ card }: { readonly card: Card }) {
	const [showAll, setShowAll] = useState(false);
	const [expandedUrl, setExpandedUrl] = useState<string>();
	if (!card.evidence.length) return null;
	const references: string[] = [];
	const sources = card.evidence.flatMap((item) => {
		const details = describe(item);
		if (details) return [{ item, details }];
		references.push(item.url);
		return [];
	});
	const rows = sources.length + (references.length > 0 ? 1 : 0);
	const extra = rows - VISIBLE_SOURCES;
	const visible = showAll ? rows : VISIBLE_SOURCES;
	return (
		<div className="flex min-w-0 flex-col items-start gap-1.5">
			<ul aria-label="Sources" className="flex w-full flex-col gap-1.5">
				{sources.slice(0, visible).map(({ item, details }) => (
					<SourceRow
						key={item.url}
						item={item}
						details={details}
						open={item.url === expandedUrl}
						onOpenChange={(open) => setExpandedUrl(open ? item.url : undefined)}
					/>
				))}
				{references.length > 0 && rows <= visible && (
					<Collapsible
						render={<li />}
						className="bg-foreground/5 hover:bg-foreground/8 rounded-lg"
						open={expandedUrl === "references"}
						onOpenChange={(open) => setExpandedUrl(open ? "references" : undefined)}
					>
						<CollapsibleTrigger
							className="focus-visible:ring-ring/50 flex w-full items-center gap-2.5 rounded-lg p-2 pr-3 text-left font-semibold outline-none focus-visible:ring-3"
							data-qa-id="activity-slack-references"
						>
							<span className="flex size-6 shrink-0 items-center justify-center">
								<SourceMark source="slack" />
							</span>
							<span className="flex-1">
								{references.length} Slack {references.length === 1 ? "reference" : "references"}
							</span>
							<ChevronDownIcon
								aria-hidden
								className={cn(
									"text-muted-foreground size-4 shrink-0",
									expandedUrl === "references" && "rotate-180",
								)}
							/>
						</CollapsibleTrigger>
						<CollapsibleContent>
							<SlackReferences urls={references} />
						</CollapsibleContent>
					</Collapsible>
				)}
			</ul>
			{extra > 0 && (
				<Button
					variant="ghost"
					size="xs"
					data-qa-id="activity-more-sources"
					aria-expanded={showAll}
					onClick={() => setShowAll(!showAll)}
				>
					<ChevronDownIcon
						aria-hidden
						data-icon="inline-start"
						className={cn(showAll && "rotate-180")}
					/>
					{showAll
						? "Show fewer sources"
						: `Show ${extra} more ${extra === 1 ? "source" : "sources"}`}
				</Button>
			)}
		</div>
	);
}
