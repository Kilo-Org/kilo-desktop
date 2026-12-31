import {
	AlarmClockOffIcon,
	CheckCheckIcon,
	ChevronDownIcon,
	ClockIcon,
	PaperclipIcon,
} from "lucide-react";
import { motion } from "motion/react";
import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	type WorkSession,
	type WorkSessionsViewProps,
	type WorkSessionStatusProps,
	Workspaces,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Avatar, AvatarFallback, AvatarGroup } from "@kilo-desktop/ui/components/avatar";
import { Badge } from "@kilo-desktop/ui/components/badge";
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
import type { Item, Section } from "./items";
import { reportFailure } from "./report-failure";
import { type Moves, slideOnMove } from "./section-moves";
import { SnoozeMenu } from "./SnoozeMenu";
import { SourceMark, time } from "./Sources";
import { StartButton, StartForm, useTaskStart } from "./StartTask";
import { TaskSources } from "./TaskSources";
import type { TaskStarts } from "./task-starts";
import { WorkspaceLabel, WorkspaceMenu } from "./WorkspaceMenu";

function itemSources({ card }: Item): Source[] {
	const sources = new Set<Source>();
	for (const item of card?.evidence ?? []) sources.add(item.source);
	return [...sources];
}

const hiddenForActions =
	"group-has-[:focus-visible]/item:opacity-0 group-hover/item:opacity-0 group-has-[[data-popup-open]]/item:opacity-0 pointer-coarse:opacity-100!";

/** Where a task was found. */
function SourceMarks({ sources }: { readonly sources: readonly Source[] }) {
	return (
		<AvatarGroup aria-hidden className="*:data-[slot=avatar]:ring-pane shrink-0 px-1">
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

/** Looks like a work session's status, which a task doesn't have until it is started. */
function NewBadge({ id }: { readonly id: string }) {
	return (
		<Badge
			id={id}
			data-qa-id="activity-new"
			className="bg-info-surface text-foreground h-6 gap-1.5 px-2.5 has-data-[icon=inline-start]:pl-2"
		>
			<span aria-hidden data-icon="inline-start" className="bg-info mx-0.5 size-1.5 rounded-full" />
			New
		</Badge>
	);
}

/** Checks the item off, which archives its work session when it has one, or reopens it. */
function DoneCheckbox({
	id,
	done,
	completing,
	onComplete,
	className,
}: {
	readonly id: string;
	readonly done: boolean;
	readonly completing: boolean;
	readonly onComplete: () => void;
	readonly className?: string | undefined;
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
				className,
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
		approval: "Needs attention",
		input: "Needs attention",
		done: "Ready for review",
		failed: "Stopped with an error",
		// A session takes its first message's title, so one without a title has no message yet.
		...(titleSource === "default" && { idle: "Not started" }),
	};
}

function Fact({ children }: { readonly children: ReactNode }) {
	return (
		<span className="inline-flex max-w-full min-w-0 items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:shrink-0">
			{children}
		</span>
	);
}

/** Additional context alongside the workspace. */
function Facts({
	item: { card, session, snoozedUntil },
	section,
	renderers: { Decorations },
}: {
	readonly item: Item;
	readonly section: Section;
	readonly renderers: WorkSessionsViewProps["renderers"];
}) {
	const attached = card?.attachments?.length ?? 0;
	return (
		<>
			{section === "snoozed" && (
				<Fact>
					<ClockIcon aria-hidden />
					{snoozedUntil ? `Until ${time.format(snoozedUntil)}` : "Until you bring it back"}
				</Fact>
			)}
			{section === "done" && card?.finished && (
				<Fact>
					<CheckCheckIcon aria-hidden />
					<span className="min-w-0 wrap-anywhere">Checked off by Kilo: {card.finished}</span>
				</Fact>
			)}
			{session && section !== "done" && (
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

function TaskDetails({ card }: { readonly card: Card }) {
	return (
		<article aria-label={card.title} className="flex min-w-0 flex-col gap-3">
			{card.why && <p className="text-foreground -mt-1 text-pretty">{card.why}</p>}
			<TaskSources card={card} />
			{card.note && <p className="wrap-anywhere whitespace-pre-line">{card.note}</p>}
			{card.attachments && <Attachments taskId={card.id} attachments={card.attachments} />}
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

function Actions({ item, section }: { readonly item: Item; readonly section: Section }) {
	const { id } = item;
	const tasks = useDomainObject(Tasks);
	if (!tasks) return null;
	const { snooze, unsnooze } = tasks.methods;
	return (
		<>
			{section === "snoozed" && (
				<IconAction
					label="End snooze"
					qaId={`activity-unsnooze-${id}`}
					onClick={() => void unsnooze({ id }).catch(reportFailure("Could not end the snooze"))}
				>
					<AlarmClockOffIcon aria-hidden />
				</IconAction>
			)}
			{section !== "done" && (
				<SnoozeMenu
					id={id}
					label={section === "snoozed" ? "Change snooze" : "Snooze"}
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
	section,
	view: { renderers, openWorkSession },
	moves,
	starts,
	completing,
	onComplete,
	expanded,
	onExpandedChange,
	onKeyDown,
}: {
	readonly item: Item;
	readonly section: Section;
	readonly view: WorkSessionsViewProps;
	readonly moves: Moves;
	readonly starts: TaskStarts;
	/** It was just checked off, and its row is on its way out. */
	readonly completing: boolean;
	readonly onComplete: (row: HTMLElement) => void;
	readonly expanded: boolean;
	readonly onExpandedChange: (expanded: boolean) => void;
	readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
	const { id, title, card, session } = item;
	const rowRef = useRef<HTMLLIElement>(null);
	const titleRef = useRef<HTMLSpanElement>(null);
	const factsId = useId();
	const statusId = useId();
	const { Status } = renderers;
	const sources = itemSources(item);
	const showsStatus = session !== undefined && section !== "done";
	const isNew = section === "todo" && !!card?.unread;
	const tasks = useDomainObject(Tasks);
	const workspaces = useDomainObjectState(Workspaces, (state) => state.workspaces) ?? [];
	const workspaceId = session ? session.workspaceId : card?.workspaceId;
	const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
	const startable = useTaskStart({
		card: session || section === "done" ? undefined : card,
		workspaceId: workspace?.id ?? null,
		rowRef,
		starts,
	});
	// The title has less space below it than above there, so what shares its line moves down to match.
	const narrowTitleLine = startable ? "@max-xl:mt-2" : undefined;
	const main = {
		"data-item-main": "",
		"data-qa-id": `activity-item-${id}`,
		"aria-label": title,
		"aria-describedby": showsStatus || isNew ? `${factsId} ${statusId}` : factsId,
		onKeyDown,
		className:
			"focus-visible:ring-ring/50 min-w-0 rounded-sm text-left font-medium outline-none after:absolute after:inset-0 focus-visible:ring-3",
		children: (
			<span
				ref={titleRef}
				className={cn(
					"block truncate bg-linear-to-r from-current to-current bg-[length:0%_1px] bg-[position:0_55%] bg-no-repeat transition-[background-size,color] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
					completing && "text-muted-foreground bg-[length:100%_1px]",
				)}
			>
				{title}
			</span>
		),
	};
	return (
		<Collapsible
			render={<motion.li ref={rowRef} layoutId={`activity-${id}`} {...slideOnMove(moves)} />}
			open={expanded}
			onOpenChange={(open) => {
				onExpandedChange(open);
				if (open && card?.unread)
					void tasks?.methods.markRead({ id }).catch(reportFailure("Could not mark this as read"));
			}}
			className={cn(
				"group/item hover:bg-state-hover rounded-xl",
				// Opaque and on top, so the rows it passes don't show through.
				moves.ids.has(id) && "bg-pane z-2",
				expanded && "bg-state-hover",
			)}
		>
			{/*
			 * The main button covers the whole line, so anything on it can be clicked. Pointing at
			 * the row swaps its sources and status for its actions, which lie over both. Touch shows
			 * the actions in a column of their own, and a narrow row keeps its status on a second line.
			 */}
			<div className="relative grid grid-cols-[auto_minmax(0,1fr)_repeat(5,auto)] items-center pr-2 pl-3">
				<DoneCheckbox
					id={id}
					done={section === "done"}
					completing={completing}
					className={narrowTitleLine}
					onComplete={() => {
						if (rowRef.current) onComplete(rowRef.current);
					}}
				/>
				<div className={cn("flex min-w-0 flex-col p-3", startable ? "@max-xl:contents" : "gap-1")}>
					<div
						className={cn(
							"flex min-w-0",
							startable &&
								"@max-xl:col-span-5 @max-xl:col-start-2 @max-xl:row-start-1 @max-xl:p-3 @max-xl:pb-1",
						)}
					>
						<Tooltip
							onOpenChange={(open, details) => {
								const label = titleRef.current;
								if (open && (!label || label.scrollWidth <= label.clientWidth)) details.cancel();
							}}
						>
							<TooltipTrigger
								render={
									session ? (
										<button type="button" {...main} onClick={() => openWorkSession(session.id)} />
									) : (
										<CollapsibleTrigger {...main} />
									)
								}
							/>
							<TooltipContent
								data-qa-id="activity-title-tooltip"
								align="start"
								className="max-w-sm wrap-anywhere"
							>
								{title}
							</TooltipContent>
						</Tooltip>
					</div>
					<div
						id={factsId}
						className={cn(
							"text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs",
							startable &&
								"@max-xl:col-start-2 @max-xl:row-start-2 @max-xl:pb-3 @max-xl:pl-3 @max-sm:col-span-2 @max-sm:col-start-1 @max-sm:pl-0",
						)}
					>
						{startable && workspaces.length > 0 ? (
							<WorkspaceMenu
								workspaces={workspaces}
								selected={workspace?.id ?? null}
								align="start"
								onSelect={(next) =>
									void tasks?.methods
										.setWorkspace({ id, workspaceId: next })
										.catch(reportFailure("Could not change the workspace"))
								}
								trigger={
									<Button
										size="xs"
										variant="ghost"
										className="relative z-1 -ml-2 max-w-full"
										aria-label={`Choose workspace: ${workspace?.name ?? "No workspace"}`}
										data-qa-id={`activity-workspace-${id}`}
									/>
								}
							>
								<WorkspaceLabel workspace={workspace} />
								<ChevronDownIcon data-icon="inline-end" aria-hidden />
							</WorkspaceMenu>
						) : (
							<Fact>
								<WorkspaceLabel workspace={workspace} />
							</Fact>
						)}
						<Facts item={item} section={section} renderers={renderers} />
					</div>
				</div>
				{startable && !expanded && (
					<StartButton
						task={startable}
						variant="ghost"
						className={cn(
							"relative z-1 col-start-6 row-start-1 mx-2 justify-self-end @max-xl:col-span-2 @max-xl:col-start-6 @max-xl:row-start-2 @max-xl:mr-1 @max-xl:mb-3",
							!startable.starting &&
								"opacity-0 group-has-[:focus-visible]/item:opacity-100 group-hover/item:opacity-100 group-has-[[data-popup-open]]/item:opacity-100 pointer-coarse:opacity-100",
						)}
					/>
				)}
				{(sources.length > 0 || isNew) && !(startable && expanded) && (
					<div
						className={cn(
							"flex items-center gap-1.5 col-start-4 row-start-1 justify-self-end",
							showsStatus ? "@max-sm:col-span-2" : "col-span-2",
							isNew && "pr-1.5",
							startable &&
								"pointer-fine:col-end-7 @max-xl:pointer-fine:col-end-8 @max-xl:row-start-2 @max-xl:mb-3 @max-xl:pointer-coarse:hidden",
							hiddenForActions,
						)}
					>
						{sources.length > 0 && <SourceMarks sources={sources} />}
						{isNew && <NewBadge id={statusId} />}
					</div>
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
				<div
					className={cn(
						"relative z-1 col-span-2 col-start-4 row-start-1 flex items-center justify-self-end opacity-0 group-has-[:focus-visible]/item:opacity-100 group-hover/item:opacity-100 group-has-[[data-popup-open]]/item:opacity-100 pointer-coarse:col-span-1 pointer-coarse:col-start-3 pointer-coarse:opacity-100",
						startable && "@max-xl:row-start-2 @max-xl:mb-3",
						startable && expanded && "opacity-100",
					)}
				>
					<Actions item={item} section={section} />
				</div>
				{card ? (
					<CollapsibleTrigger
						render={<Button size="icon-sm" variant="ghost" />}
						aria-label="Details"
						className={cn("relative z-1 col-start-7 row-start-1", narrowTitleLine)}
						data-qa-id={`activity-details-${id}`}
					>
						<ChevronDownIcon
							aria-hidden
							className={cn("text-muted-foreground size-4", expanded && "rotate-180")}
						/>
					</CollapsibleTrigger>
				) : (
					<span className="col-start-7 row-start-1 size-7" />
				)}
			</div>
			{card && (
				<CollapsibleContent>
					<div className="px-3 pb-4 @sm:pr-4 @sm:pl-11">
						<TaskDetails card={card} />
						{startable && <StartForm task={startable} />}
					</div>
				</CollapsibleContent>
			)}
		</Collapsible>
	);
}
