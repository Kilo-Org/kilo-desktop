import { AlarmClockOffIcon, ChevronDownIcon, ClockIcon, PaperclipIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	type WorkSession,
	type WorkSessionsViewProps,
	type WorkSessionStatusProps,
	Workspaces,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Avatar, AvatarFallback, AvatarGroup } from "@kilo-desktop/ui/components/avatar";
import { Button } from "@kilo-desktop/ui/components/button";
import { Checkbox } from "@kilo-desktop/ui/components/checkbox";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { type Card, type Source, Tasks } from "../contracts";
import { Attachments } from "./Attachments";
import { DeleteAction } from "./DeleteAction";
import { GithubItem } from "./GithubItem";
import type { Item, Tab } from "./items";
import { JiraIssue } from "./JiraIssue";
import { reportFailure } from "./report-failure";
import { SlackMessage } from "./SlackMessage";
import { SnoozeMenu } from "./SnoozeMenu";
import { SourceLink } from "./SourceLink";
import { SourceMark, time } from "./Sources";
import { StartSession } from "./StartSession";
import { WorkList } from "./WorkList";
import { WorkspaceLabel } from "./WorkspaceMenu";

function itemSources({ card }: Item): Source[] {
	const sources = new Set<Source>();
	if (card?.message) sources.add("slack");
	for (const item of card?.evidence ?? []) sources.add(item.source);
	return [...sources];
}

const hiddenForActions =
	"group-focus-within/item:opacity-0 group-hover/item:opacity-0 group-has-[[data-popup-open]]/item:opacity-0 pointer-coarse:opacity-100!";

/** Where a task was found. */
function SourceMarks({
	sources,
	className,
}: {
	readonly sources: readonly Source[];
	readonly className?: string;
}) {
	return (
		<AvatarGroup
			aria-hidden
			className={cn("*:data-[slot=avatar]:ring-pane shrink-0 px-1", className)}
		>
			{sources.map((source) => (
				<Avatar key={source} size="sm">
					<AvatarFallback className="text-foreground">
						<SourceMark source={source} className="size-3.5" />
					</AvatarFallback>
				</Avatar>
			))}
		</AvatarGroup>
	);
}

/** Checks the item off, which archives its work session when it has one, or reopens it. */
function DoneCheckbox({
	id,
	done,
	completing,
	onComplete,
}: {
	readonly id: string;
	readonly done: boolean;
	readonly completing: boolean;
	readonly onComplete: () => void;
}) {
	const tasks = useDomainObject(Tasks);
	return (
		<Checkbox
			aria-label="Done"
			data-qa-id={`activity-done-${id}`}
			className={cn(
				"z-1 size-5 rounded-full",
				completing &&
					"[&_svg]:transition-[clip-path] [&_svg]:duration-200 [&_svg]:ease-[cubic-bezier(0.23,1,0.32,1)] [&_svg]:[clip-path:inset(0)] motion-safe:starting:[&_svg]:[clip-path:inset(0_100%_0_0)]",
			)}
			checked={done || completing}
			onCheckedChange={(checked) => {
				if (checked) onComplete();
				else if (done)
					void tasks?.methods
						.setArchived({ id, archived: false })
						.catch(reportFailure("Could not reopen this"));
			}}
		/>
	);
}

/** A finished turn waits for the person here, which "Unread" doesn't say. */
function statusLabels({ titleSource }: WorkSession): NonNullable<WorkSessionStatusProps["labels"]> {
	return {
		approval: "Needs approval",
		input: "Needs your input",
		done: "Ready for review",
		// A session takes its first message's title, so one without a title has no message yet.
		...(titleSource === "default" && { idle: "Not started" }),
	};
}

function Fact({ children }: { readonly children: ReactNode }) {
	return (
		<span className="inline-flex max-w-48 min-w-0 shrink-0 items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:shrink-0">
			{children}
		</span>
	);
}

/** The card's second line: the workspace, then what else there is to know at a glance. */
function Facts({
	item: { card, session, snoozedUntil },
	tab,
	renderers: { Decorations },
}: {
	readonly item: Item;
	readonly tab: Tab;
	readonly renderers: WorkSessionsViewProps["renderers"];
}) {
	const attached = card?.attachments?.length ?? 0;
	const workspaceId = session ? session.workspaceId : card?.workspaceId;
	const workspace = useDomainObjectState(Workspaces, (state) =>
		state.workspaces.find((candidate) => candidate.id === workspaceId),
	);
	return (
		<>
			<Fact>
				<WorkspaceLabel workspace={workspace} />
			</Fact>
			{tab === "snoozed" && (
				<Fact>
					<ClockIcon aria-hidden />
					{snoozedUntil ? `Until ${time.format(snoozedUntil)}` : "Until you bring it back"}
				</Fact>
			)}
			{session && tab !== "done" && (
				<span className="inline-flex shrink-0 empty:hidden">
					<Decorations workSession={session} slot="row" />
				</span>
			)}
			{attached > 0 && (
				<Fact>
					<PaperclipIcon aria-hidden />
					<span className="sr-only">Attachments: </span>
					{attached}
				</Fact>
			)}
		</>
	);
}

function TaskDetails({ card, startable }: { readonly card: Card; readonly startable: boolean }) {
	const work = card.evidence.filter((item) => item.source !== "slack");
	const [only] = work;
	const single = work.length === 1;
	const thread = card.message?.url ?? card.evidence.find((item) => item.source === "slack")?.url;
	return (
		<article aria-label={card.title} className="flex flex-col gap-4">
			{card.why && <p className="text-muted-foreground">{card.why}</p>}
			{card.message && <SlackMessage message={card.message} />}
			{single && only?.source === "jira" && only.issue && (
				<JiraIssue url={only.url} issue={only.issue} />
			)}
			{single && only?.source === "github" && only.item && <GithubItem item={only.item} />}
			{work.length > 1 && <WorkList items={work} />}
			{card.note && <p className="wrap-anywhere whitespace-pre-line">{card.note}</p>}
			{card.attachments && <Attachments taskId={card.id} attachments={card.attachments} />}
			<div className="flex flex-wrap items-center gap-2 *:max-w-full empty:hidden">
				{startable && <StartSession card={card} />}
				{thread && <SourceLink url={thread} />}
				{single && only && <SourceLink url={only.url} />}
			</div>
		</article>
	);
}

function IconAction({
	label,
	qaId,
	onClick,
	children,
}: {
	readonly label: string;
	readonly qaId: string;
	readonly onClick: () => void;
	readonly children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={<Button size="icon-sm" variant="ghost" />}
				aria-label={label}
				data-qa-id={qaId}
				onClick={onClick}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

function Actions({ item, tab }: { readonly item: Item; readonly tab: Tab }) {
	const { id } = item;
	const tasks = useDomainObject(Tasks);
	if (!tasks) return null;
	const { snooze, unsnooze } = tasks.methods;
	return (
		<>
			{tab === "snoozed" && (
				<IconAction
					label="End snooze"
					qaId={`activity-unsnooze-${id}`}
					onClick={() => void unsnooze({ id }).catch(reportFailure("Could not end the snooze"))}
				>
					<AlarmClockOffIcon aria-hidden />
				</IconAction>
			)}
			{tab !== "done" && (
				<SnoozeMenu
					id={id}
					label={tab === "snoozed" ? "Change snooze" : "Snooze"}
					onSnooze={(until) =>
						void snooze({ id, until }).catch(reportFailure("Could not snooze this"))
					}
				/>
			)}
			<DeleteAction item={item} />
		</>
	);
}

/**
 * One look for every item in every tab: a checkbox for done, then the item. Selecting an item opens its work session, or its
 * details while it has none; the chevron shows a task's details either way.
 */
export function ItemCard({
	item,
	tab,
	view: { renderers, openWorkSession },
	completing,
	onComplete,
	expanded,
	onExpandedChange,
	onKeyDown,
}: {
	readonly item: Item;
	readonly tab: Tab;
	readonly view: WorkSessionsViewProps;
	/** It was just checked off, and its row is on its way out. */
	readonly completing: boolean;
	readonly onComplete: (row: HTMLElement) => void;
	readonly expanded: boolean;
	readonly onExpandedChange: (expanded: boolean) => void;
	readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
	const { id, title, card, session } = item;
	const rowRef = useRef<HTMLLIElement>(null);
	const factsId = useId();
	const statusId = useId();
	const { Status } = renderers;
	const sources = itemSources(item);
	const showsStatus = session !== undefined && tab !== "done";
	const main = {
		"data-item-main": "",
		"data-qa-id": `activity-item-${id}`,
		"aria-label": title,
		"aria-describedby": `${factsId} ${statusId}`,
		onKeyDown,
		className:
			"focus-visible:ring-ring/50 flex min-w-0 flex-1 flex-col gap-1 rounded-xl p-3 text-left font-medium outline-none after:absolute after:inset-0 focus-visible:ring-3",
		children: (
			<>
				<span className="text-pretty">
					{/* A line drawn as the background of inline text runs on from one line to the next. */}
					<span
						className={cn(
							"bg-linear-to-r from-current to-current bg-[length:0%_1px] bg-[position:0_55%] bg-no-repeat transition-[background-size,color] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
							completing && "text-muted-foreground bg-[length:100%_1px]",
						)}
					>
						{title}
					</span>
				</span>
				<span
					id={factsId}
					className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 font-normal"
				>
					<Facts item={item} tab={tab} renderers={renderers} />
				</span>
			</>
		),
	};
	return (
		<Collapsible
			render={<li ref={rowRef} />}
			open={expanded}
			onOpenChange={onExpandedChange}
			className={cn("group/item hover:bg-state-hover rounded-xl", expanded && "bg-state-hover")}
		>
			{/*
			 * The main button covers the whole line, so anything on it can be clicked. Pointing at
			 * the row swaps its sources and status for its actions, which lie over both. Touch shows
			 * the actions in a column of their own, and a narrow row keeps its status on a second line.
			 */}
			<div className="relative grid grid-cols-[auto_minmax(0,1fr)_repeat(4,auto)] items-center pr-2 pl-3">
				<DoneCheckbox
					id={id}
					done={tab === "done"}
					completing={completing}
					onComplete={() => {
						if (rowRef.current) onComplete(rowRef.current);
					}}
				/>
				{session ? (
					<button type="button" {...main} onClick={() => openWorkSession(session.id)} />
				) : (
					<CollapsibleTrigger {...main} />
				)}
				{sources.length > 0 && (
					<SourceMarks
						sources={sources}
						className={cn(
							"col-start-4 row-start-1 justify-self-end",
							showsStatus ? "@max-sm:col-span-2" : "col-span-2",
							hiddenForActions,
						)}
					/>
				)}
				{session && showsStatus && (
					<span
						id={statusId}
						className={cn(
							"flex @max-sm:col-span-full @max-sm:col-start-2 @max-sm:row-start-2 @max-sm:pb-3 @max-sm:pl-3 @max-sm:opacity-100! @sm:col-start-5 @sm:row-start-1 @sm:justify-self-end @sm:px-1.5",
							hiddenForActions,
						)}
					>
						<Status workSession={session} labels={statusLabels(session)} variant="badge" />
					</span>
				)}
				<div className="relative z-1 col-span-2 col-start-4 row-start-1 flex items-center justify-self-end opacity-0 group-focus-within/item:opacity-100 group-hover/item:opacity-100 group-has-[[data-popup-open]]/item:opacity-100 pointer-coarse:col-span-1 pointer-coarse:col-start-3 pointer-coarse:opacity-100">
					<Actions item={item} tab={tab} />
				</div>
				{card ? (
					<CollapsibleTrigger
						render={<Button size="icon-sm" variant="ghost" />}
						aria-label="Details"
						className="relative z-1 col-start-6 row-start-1"
						data-qa-id={`activity-details-${id}`}
					>
						<ChevronDownIcon
							aria-hidden
							className={cn("text-muted-foreground size-4", expanded && "rotate-180")}
						/>
					</CollapsibleTrigger>
				) : (
					<span className="col-start-6 row-start-1 size-7" />
				)}
			</div>
			{card && (
				<CollapsibleContent>
					<div className="px-3 pb-4 @sm:pr-4 @sm:pl-11">
						<TaskDetails card={card} startable={!session && tab !== "done"} />
					</div>
				</CollapsibleContent>
			)}
		</Collapsible>
	);
}
