import { RefreshCwIcon, SlidersHorizontalIcon } from "lucide-react";
import { useState } from "react";

import { useDomainObject, useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";
import { KiloAccount } from "@kilo-desktop/plugin-core/contracts";
import type { NavigationItemCountProps } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@kilo-desktop/ui/components/dialog";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { type ActivityState, Tasks } from "../contracts";
import { BackgroundChecks } from "./BackgroundChecks";
import { ConfirmAction } from "./ConfirmAction";
import { SourceMark, Sources, sourceNames, sourceTint, time } from "./Sources";
import { TaskQueue } from "./TaskQueue";

export function ActivityCount({ renderCount }: NavigationItemCountProps) {
	return renderCount(useDomainObjectState(Tasks, (state) => state.cards.length) ?? 0);
}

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

function summary({ sources, cards, runs }: ActivityState) {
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
		return cards.length ? `${action} Saved tasks may be out of date.` : action;
	}
	if (!runs.length) return `Check ${names} again to find tasks.`;
	if (!cards.length) return `No tasks found in ${names}.`;
	const origins = new Set(
		cards.flatMap((card) => card.evidence.map(({ source }) => sourceNames[source])),
	);
	return (
		<>
			<span className="text-foreground font-medium">
				{cards.length} {cards.length === 1 ? "task" : "tasks"}
			</span>{" "}
			from {list.format(origins)}
		</>
	);
}

export function ActivityView() {
	const kernel = useKernel();
	const tasks = useDomainObject(Tasks);
	const state = useDomainObjectState(Tasks, (value) => value);
	const name = useDomainObjectState(KiloAccount, (account) =>
		account.signedIn ? account.profile?.profile.name?.trim().split(/\s+/)[0] : undefined,
	);
	const [welcome] = useState(greeting);
	const [error, setError] = useState<{ runId: string | undefined; message: string }>();
	if (!tasks || !state) return <p role="status">Activity is unavailable.</p>;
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
			{(state.runs.length > 0 || state.cards.length > 0) && (
				<div className="border-border-subtle flex justify-start border-t pt-3">
					<ConfirmAction
						id="clear"
						label="Clear history"
						onConfirm={() => run(tasks.methods.clear({}))}
					>
						This stops any current check and removes saved tasks and check history from this device.
						Your sources stay connected.
					</ConfirmAction>
				</div>
			)}
		</>
	);
	if (!state.sources.some((item) => item.accountId)) {
		return (
			<section
				data-qa-id="activity-view"
				aria-label="Activity"
				className="flex min-h-0 flex-1 overflow-y-auto px-5 py-10 text-sm wrap-anywhere"
			>
				<div className="m-auto flex w-full max-w-md flex-col gap-4">
					<header className="mb-1 flex flex-col gap-1.5 text-center">
						<SetupIllustration />
						<h1 className="text-2xl font-semibold tracking-tight">Set up Activity</h1>
						<p className="text-muted-foreground mx-auto max-w-sm text-balance">
							Connect Slack, Jira or GitHub to find requests and follow-ups that need your
							attention. You can add the others later.
						</p>
					</header>
					{connections}
				</div>
			</section>
		);
	}
	const last = Math.max(...state.sources.map((item) => item.lastSuccess ?? 0));
	return (
		<section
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
							{summary(state)}
						</p>
						{alert}
					</div>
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
									<DialogDescription>Choose where and when Kilo looks for tasks.</DialogDescription>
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
				</header>
				{state.cards.length > 0 && <TaskQueue cards={state.cards} />}
			</div>
		</section>
	);
}
