import { ChevronDownIcon, RefreshCwIcon, SlidersHorizontalIcon } from "lucide-react";
import { MotionConfig, motion } from "motion/react";
import { type ReactNode, useState } from "react";

import {
	type RendererKernel,
	useDomainObject,
	useDomainObjectState,
	useKernel,
} from "@kilo-desktop/kernel/web";
import { KiloAccount } from "@kilo-desktop/plugin-core/contracts";
import type {
	NavigationItemCountProps,
	WorkSessionsViewProps,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@kilo-desktop/ui/components/dialog";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";
import { PaneTabsList, PaneTabsTrigger } from "@kilo-desktop/ui/components/pane-tabs";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Tabs, TabsContent } from "@kilo-desktop/ui/components/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { type ActivityState, type Card, Tasks } from "../contracts";
import { AddTask, EMPTY_DRAFT } from "./AddTask";
import { useCollapsedSections } from "./collapsed-sections";
import { BackgroundChecks } from "./BackgroundChecks";
import { ConfirmAction } from "./ConfirmAction";
import { ItemList } from "./ItemList";
import { type Section, type Tab, TABS, useItems } from "./items";
import { MOVE_TRANSITION, slideOnMove, useMoves } from "./section-moves";
import { SourceMark, Sources, sourceNames, sourceTint, time } from "./Sources";
import { useTaskStarts } from "./task-starts";

/** What is still to be started; work in progress has its own place in the session list. */
export function ActivityCount({ renderCount }: NavigationItemCountProps) {
	return renderCount(useItems()?.todo.length ?? 0);
}

const tabNames: Record<Tab, string> = {
	active: "Active",
	snoozed: "Snoozed",
	done: "Done",
};
const tabs = Object.keys(TABS) as Tab[];
const sectionNames: Record<(typeof TABS)["active"][number], string> = {
	todo: "To-do",
	"in-progress": "In progress",
};
const emptyTabs: Record<Exclude<Tab, "active">, readonly [title: string, description: string]> = {
	snoozed: ["Nothing snoozed", "Snooze a task or session to bring it back later."],
	done: ["Nothing done yet", "Check off tasks and sessions as you finish them."],
};

// Switching views unmounts Activity. Keep only a place per window, never task content.
interface Place {
	readonly tab: Tab;
	/** An item that leaves its section arrives closed in the next. */
	readonly expanded?: { readonly section: Section; readonly id: string } | undefined;
}
const places = new WeakMap<RendererKernel, Place>();

function greeting() {
	const hour = new Date().getHours();
	if (hour < 12) return "Good morning";
	return hour < 18 ? "Good afternoon" : "Good evening";
}

/** The middle card comes last so it sits on top where the tilted ones reach it. */
const setupCards = [
	["slack", "left-0 top-1.5 -rotate-12"],
	["jira", "right-0 top-1.5 rotate-12"],
	["github", "left-1/2 top-0 -translate-x-1/2"],
] as const;

function SetupIllustration() {
	return (
		<div aria-hidden className="relative mx-auto mb-2 h-16 w-56">
			{setupCards.map(([source, position]) => (
				<div
					key={source}
					className={cn(
						"bg-card absolute w-[4.75rem] overflow-hidden rounded-lg border shadow-sm",
						position,
					)}
				>
					<div className={sourceTint[source]}>
						<div className="flex items-center gap-2 px-2 py-1.5">
							<SourceMark source={source} className="size-3" />
							<span className="bg-foreground/30 h-1 flex-1 rounded-full" />
						</div>
					</div>
					<div className="flex flex-col gap-1.5 p-2">
						<span className="bg-foreground/20 h-1 rounded-full" />
						<span className="bg-foreground/15 h-1 w-2/3 rounded-full" />
					</div>
				</div>
			))}
		</div>
	);
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

/** `found` is the suggestions not started yet. */
function summary({ sources, runs }: ActivityState, found: readonly Card[]) {
	if (!sources.some((item) => item.accountId || item.status === "authorizing"))
		return "Add tasks yourself, or connect a source to find them.";
	const names = list.format(
		sources.filter((item) => item.accountId).map((item) => sourceNames[item.source]),
	);
	if (sources.some((item) => item.status === "checking")) return `Checking ${names} for tasks...`;
	const authorizing = sources.filter((item) => item.status === "authorizing");
	if (authorizing.some((item) => item.source !== "github"))
		return "Finish connecting in your browser to start the check.";
	if (authorizing.length) return "Connecting to GitHub...";
	const problem = sources.find((item) => item.status === "failed" || item.status === "reconnect");
	if (problem) {
		const name = sourceNames[problem.source];
		const action =
			problem.status === "reconnect"
				? `Reconnect ${name} in Customize.`
				: `I couldn't finish checking ${name}. See Customize for details.`;
		return found.length ? `${action} Saved tasks may be out of date.` : action;
	}
	if (!runs.length) return `Check ${names} again to find tasks.`;
	if (!found.length) return `No tasks found in ${names}.`;
	const origins = new Set(
		found.flatMap((card) => card.evidence.map(({ source }) => sourceNames[source])),
	);
	return (
		<>
			<span className="text-foreground font-medium">
				{found.length} {found.length === 1 ? "task" : "tasks"}
			</span>{" "}
			from {list.format(origins)}
		</>
	);
}

function ConnectSources({ children }: { readonly children: ReactNode }) {
	return (
		<section
			aria-labelledby="activity-connect-title"
			className="mx-auto flex w-full max-w-md flex-col gap-4 py-6"
		>
			<header className="mb-1 flex flex-col gap-1.5 text-center">
				<SetupIllustration />
				<h2 id="activity-connect-title" className="text-lg font-semibold tracking-tight">
					Let Kilo find tasks for you
				</h2>
				<p className="text-muted-foreground mx-auto max-w-sm text-balance">
					Connect Slack, Jira or GitHub to find requests and follow-ups that need your attention.
					You can add the others later.
				</p>
			</header>
			{children}
		</section>
	);
}

export function ActivityView(view: WorkSessionsViewProps) {
	const kernel = useKernel();
	const tasks = useDomainObject(Tasks);
	const state = useDomainObjectState(Tasks, (value) => value);
	const starts = useTaskStarts(view.openWorkSession);
	const items = useItems(starts.known);
	const moves = useMoves(items);
	const sections = useCollapsedSections();
	const name = useDomainObjectState(KiloAccount, (account) =>
		account.signedIn ? account.profile?.profile.name?.trim().split(/\s+/)[0] : undefined,
	);
	const [welcome] = useState(greeting);
	// Here rather than in the composer, which is unmounted while another tab shows.
	const [draft, setDraft] = useState(EMPTY_DRAFT);
	const [place, setPlace] = useState<Place>(() => places.get(kernel) ?? { tab: "active" });
	const [error, setError] = useState<{ runId: string | undefined; message: string }>();
	if (!tasks || !state || !items) return <p role="status">Activity is unavailable.</p>;
	const goTo = (next: Place) => {
		places.set(kernel, next);
		setPlace(next);
	};
	const connected = state.sources.some((item) => item.accountId);
	const suggestions = state.cards.filter((card) => !card.manual);
	const found = items.todo.flatMap(({ card }) => (card && !card.manual ? card : []));
	const runId = state.runs[0]?.id;
	const checking = state.runs.some((run) => run.finishedAt === undefined);
	const run = (action: Promise<unknown>) => {
		setError(undefined);
		void action.catch((reason: Error) => setError({ runId, message: reason.message }));
	};
	const alert = error && error.runId === runId && (
		<p role="alert" className="text-destructive">
			{error.message}
		</p>
	);
	const connections = (
		<>
			<Sources
				state={state}
				connect={(source) => run(tasks.methods.connect({ source }))}
				disconnect={(source) => run(tasks.methods.disconnect({ source }))}
			/>
			{alert}
			{(state.runs.length > 0 || suggestions.length > 0) && (
				<div className="border-border-subtle flex justify-start border-t pt-3">
					<ConfirmAction
						id="clear"
						label="Clear history"
						onConfirm={() => run(tasks.methods.clear({}))}
					>
						This stops any current check and removes the tasks Kilo found, in every tab, and check
						history from this device. Tasks you added, sessions and connected sources stay.
					</ConfirmAction>
				</div>
			)}
		</>
	);
	const countOf = (tab: Tab) =>
		TABS[tab].reduce((count, section) => count + items[section].length, 0);
	const listProps = (section: Section) => ({
		items: items[section],
		section,
		view,
		moves,
		starts,
		expandedId: place.expanded?.section === section ? place.expanded.id : undefined,
		onExpand: (id: string | undefined) =>
			goTo({ tab: place.tab, expanded: id === undefined ? undefined : { section, id } }),
	});
	const last = Math.max(...state.sources.map((item) => item.lastSuccess ?? 0));
	return (
		<motion.section
			layoutScroll
			data-qa-id="activity-view"
			aria-label="Activity"
			className="@container min-h-0 min-w-0 flex-1 [scrollbar-gutter:stable_both-edges] overflow-y-auto overscroll-contain text-sm wrap-anywhere"
		>
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6 @lg:px-8 @lg:py-12">
				<header className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 flex-col gap-1">
						<h1 className="text-2xl font-semibold tracking-tight">
							{welcome}
							{name && `, ${name}`}
						</h1>
						<p role="status" className="text-muted-foreground">
							{summary(state, found)}
						</p>
						{connected && alert}
					</div>
					{connected && (
						<div className="flex flex-wrap items-center gap-1">
							{checking ? (
								<Button
									size="sm"
									variant="ghost"
									data-qa-id="activity-cancel"
									onClick={() => run(tasks.methods.cancel({}))}
								>
									<Spinner aria-hidden /> Cancel check
								</Button>
							) : (
								<Tooltip>
									<TooltipTrigger
										render={<Button size="sm" variant="ghost" />}
										disabled={!state.signedIn}
										data-qa-id="activity-refresh"
										onClick={() => run(kernel.commands.execute("kilo.activity/refresh"))}
									>
										<RefreshCwIcon data-icon="inline-start" /> Check again
									</TooltipTrigger>
									{last > 0 && state.runs.length > 0 && (
										<TooltipContent>Last checked {time.format(last)}</TooltipContent>
									)}
								</Tooltip>
							)}
							<Dialog>
								<DialogTrigger
									data-qa-id="activity-customize"
									render={<Button size="sm" variant="outline" />}
								>
									<SlidersHorizontalIcon data-icon="inline-start" /> Customize
								</DialogTrigger>
								<DialogContent className="max-h-[90dvh] overflow-y-auto p-5 wrap-anywhere sm:max-w-md">
									<DialogHeader>
										<DialogTitle>Customize Activity</DialogTitle>
										<DialogDescription>
											Choose where and when Kilo looks for tasks.
										</DialogDescription>
									</DialogHeader>
									<BackgroundChecks
										background={state.background}
										disabled={!state.signedIn}
										onChange={(enabled) => run(tasks.methods.setBackgroundChecks({ enabled }))}
									/>
									{connections}
								</DialogContent>
							</Dialog>
						</div>
					)}
				</header>
				<Tabs value={place.tab} onValueChange={(tab: Tab) => goTo({ tab })} className="gap-4">
					<PaneTabsList
						aria-label="Activity"
						className="no-scrollbar relative max-w-full overflow-x-auto"
					>
						{tabs.map((tab) => (
							<PaneTabsTrigger
								key={tab}
								value={tab}
								className="flex-none"
								data-qa-id={`activity-tab-${tab}`}
							>
								{tabNames[tab]}
								{tab !== "done" && countOf(tab) > 0 && (
									<span className="text-muted-foreground text-xs tabular-nums">{countOf(tab)}</span>
								)}
							</PaneTabsTrigger>
						))}
					</PaneTabsList>
					<MotionConfig reducedMotion="user" transition={MOVE_TRANSITION}>
						<TabsContent value="active" className="flex flex-col gap-1">
							<AddTask draft={draft} onDraft={setDraft} startTask={starts.start} />
							{TABS.active.map((section) => (
								<div
									key={section}
									data-qa-id={`activity-section-${section}`}
									className="mt-3 flex flex-col gap-1 empty:hidden"
								>
									<ItemList
										{...listProps(section)}
										label={sectionNames[section]}
										collapsed={sections.isCollapsed(section)}
										heading={
											<motion.h2 className="-ml-2.5 self-start" {...slideOnMove(moves)}>
												<Button
													size="sm"
													variant="ghost"
													className="group/section gap-1.5 text-sm font-semibold aria-expanded:not-hover:bg-transparent"
													aria-expanded={!sections.isCollapsed(section)}
													data-qa-id={`activity-toggle-${section}`}
													onClick={() => sections.toggle(section)}
												>
													{sectionNames[section]}
													{items[section].length > 0 && (
														<span className="text-muted-foreground text-xs font-normal tabular-nums">
															{items[section].length}
														</span>
													)}
													<ChevronDownIcon
														aria-hidden
														data-icon="inline-end"
														className="text-muted-foreground -rotate-90 transition-transform duration-150 group-aria-expanded/section:rotate-0 motion-reduce:transition-none"
													/>
												</Button>
											</motion.h2>
										}
									/>
								</div>
							))}
							{!connected && (
								<motion.div {...slideOnMove(moves)}>
									<ConnectSources>{connections}</ConnectSources>
								</motion.div>
							)}
						</TabsContent>
						{(["snoozed", "done"] as const).map((tab) => (
							<TabsContent key={tab} value={tab} className="flex flex-col gap-1">
								<ItemList
									{...listProps(tab)}
									label={tabNames[tab]}
									empty={
										<Empty className="py-16">
											<EmptyHeader>
												<EmptyTitle>{emptyTabs[tab][0]}</EmptyTitle>
												<EmptyDescription>{emptyTabs[tab][1]}</EmptyDescription>
											</EmptyHeader>
										</Empty>
									}
								/>
							</TabsContent>
						))}
					</MotionConfig>
				</Tabs>
			</div>
		</motion.section>
	);
}
