import { type KeyboardEvent, useState } from "react";

import { type RendererKernel, useKernel } from "@kilo-desktop/kernel/web";
import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@kilo-desktop/ui/components/accordion";
import { Button } from "@kilo-desktop/ui/components/button";

import type { Card } from "../contracts";
import { GithubItem } from "./GithubItem";
import { JiraIssue } from "./JiraIssue";
import { SlackMessage } from "./SlackMessage";
import { SourceLink } from "./SourceLink";
import { SourceMark } from "./Sources";
import { StartSession } from "./StartSession";
import { WorkList } from "./WorkList";

// Switching views unmounts Activity. Keep only a cursor per window, never task content.
const selections = new WeakMap<RendererKernel, string>();

function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number, count: number) {
	const destinations: Record<string, number> = {
		ArrowUp: index - 1,
		ArrowDown: index + 1,
		Home: 0,
		End: count - 1,
	};
	const next = destinations[event.key];
	if (next === undefined) return;
	event.preventDefault();
	event.currentTarget
		.closest("ol")
		?.querySelectorAll<HTMLButtonElement>('[data-slot="accordion-trigger"]')
		[next]?.focus();
}

function TaskSummary({ card }: { readonly card: Card }) {
	const { message, title, why } = card;
	const preview = why || (message && `From ${message.author}`);
	return (
		<>
			<SourceMark
				source={message ? "slack" : card.evidence[0]!.source}
				className="mt-0.5 size-4.5"
			/>
			<span className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="text-pretty">{title}</span>
				{preview && (
					<span className="text-muted-foreground line-clamp-1 font-normal group-aria-expanded/accordion-trigger:line-clamp-none">
						{preview}
					</span>
				)}
			</span>
		</>
	);
}

function TaskDetails({ card }: { readonly card: Card }) {
	const work = card.evidence.filter((item) => item.source !== "slack");
	const [only] = work;
	const single = work.length === 1;
	const thread = card.message?.url ?? card.evidence.find((item) => item.source === "slack")?.url;
	return (
		<article aria-label={card.title} className="flex flex-col gap-4">
			{card.message && <SlackMessage message={card.message} />}
			{single && only?.source === "jira" && only.issue && (
				<JiraIssue url={only.url} issue={only.issue} />
			)}
			{single && only?.source === "github" && only.item && <GithubItem item={only.item} />}
			{work.length > 1 && <WorkList items={work} />}
			<div className="flex flex-wrap items-center gap-2 *:max-w-full">
				<StartSession card={card} />
				{thread && <SourceLink url={thread} />}
				{single && only && <SourceLink url={only.url} />}
			</div>
		</article>
	);
}

export function TaskQueue({ cards: ranked }: { readonly cards: Card[] }) {
	const kernel = useKernel();
	const [selected, setSelected] = useState(() => selections.get(kernel));
	// Hold only the visible order while reading. Content and removals always come from Tasks.
	const [order, setOrder] = useState<string[]>([]);
	const byId = new Map(ranked.map((card) => [card.id, card]));
	const ids = new Set([...order, ...byId.keys()]);
	const cards = Array.from(ids).flatMap((id) => byId.get(id) ?? []);
	const rank = new Map(ranked.map((card, index) => [card.id, index]));
	const updates = cards.filter((card, index) => rank.get(card.id)! < index).length;
	const holdOrder = () => setOrder(cards.map((card) => card.id));
	function select(id: string | undefined) {
		if (id) selections.set(kernel, id);
		else selections.delete(kernel);
		setSelected(id);
	}
	return (
		<>
			<Accordion
				render={<ol />}
				aria-label="Tasks"
				value={selected ? [selected] : []}
				onValueChange={([id]: string[]) => select(id)}
				onPointerEnter={holdOrder}
				onFocus={holdOrder}
				className="-mx-3 w-auto gap-1"
			>
				{cards.map((card, index) => (
					<AccordionItem
						render={<li />}
						key={card.id}
						value={card.id}
						className="hover:bg-state-hover data-open:bg-state-hover rounded-xl border-none"
					>
						<AccordionTrigger
							data-qa-id={`activity-task-${card.id}`}
							aria-label={card.title}
							aria-description={card.why || undefined}
							onKeyDown={(event) => moveFocus(event, index, cards.length)}
							className="min-w-0 gap-3 rounded-xl p-3 transition-none hover:no-underline"
						>
							<TaskSummary card={card} />
						</AccordionTrigger>
						<AccordionContent className="px-3 pb-4 @sm:pr-4 @sm:pl-10.5">
							<TaskDetails card={card} />
						</AccordionContent>
					</AccordionItem>
				))}
			</Accordion>
			{updates > 0 && (
				<Button
					variant="secondary"
					size="sm"
					data-qa-id="activity-apply-updates"
					className="self-center"
					onClick={() => {
						setOrder([...byId.keys()]);
						select(ranked[0]!.id);
					}}
				>
					{updates} {updates === 1 ? "update" : "updates"}
				</Button>
			)}
		</>
	);
}
