import { ChevronRightIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";

import { type RendererKernel, useKernel } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { Card } from "../contracts";
import { SlackMessage } from "./SlackMessage";
import { SourceLink } from "./SourceLink";
import { SourceMark, sourceTint } from "./Sources";
import { StartSession } from "./StartSession";

// Switching views unmounts Home. Keep only a cursor per window, never task content.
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
		?.querySelectorAll<HTMLButtonElement>("button[aria-current]")
		[next]?.focus();
}

function TaskBody({ card }: { readonly card: Card }) {
	return (
		<>
			{card.message ? (
				<>
					<SlackMessage message={card.message} />
					{card.why && <p className="text-muted-foreground">{card.why}</p>}
				</>
			) : (
				<div className="flex items-start justify-between gap-3">
					<p className="text-foreground/85 min-w-0 flex-1">{card.why}</p>
					<SourceLink url={card.evidence[0]!.url} />
				</div>
			)}
			<StartSession card={card} />
		</>
	);
}

function TaskCard({ card }: { readonly card: Card }) {
	const source = card.evidence[0]!.source;
	return (
		<article
			aria-label={card.title}
			className="bg-card border-border-subtle overflow-hidden rounded-lg border"
		>
			<header className={cn("flex items-start gap-2.5 px-4 py-3", sourceTint[source])}>
				<SourceMark source={source} className="mt-1" />
				<h2 className="min-w-0 flex-1 text-base font-semibold text-pretty">{card.title}</h2>
			</header>
			<div className="flex flex-col gap-4 p-4">
				<TaskBody card={card} />
			</div>
		</article>
	);
}

export function TaskQueue({
	cards: ranked,
	children,
}: {
	readonly cards: Card[];
	readonly children: ReactNode;
}) {
	const kernel = useKernel();
	const [compact, setCompact] = useState(false);
	const [selected, setSelected] = useState<string | null | undefined>(() => selections.get(kernel));
	// Hold only the visible order while reading. Content and removals always come from Tasks.
	const [order, setOrder] = useState<string[]>([]);
	const byId = new Map(ranked.map((card) => [card.id, card]));
	const ids = new Set([...order, ...byId.keys()]);
	const cards = Array.from(ids).flatMap((id) => byId.get(id) ?? []);
	const rank = new Map(ranked.map((card, index) => [card.id, index]));
	const updates = cards.filter((card, index) => rank.get(card.id)! < index).length;
	const holdOrder = () => setOrder(cards.map((card) => card.id));
	const active =
		compact && selected === null
			? undefined
			: (cards.find((card) => card.id === selected) ?? cards[0]);
	const split = !compact && cards.length > 0;
	function measure(element: HTMLElement | null) {
		if (!element) return;
		const observer = new ResizeObserver(() => setCompact(element.clientWidth < 800));
		observer.observe(element);
		return () => observer.disconnect();
	}
	function select(id: string) {
		selections.set(kernel, id);
		setSelected(id);
	}
	return (
		<div ref={measure} className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 gap-6">
			<div
				className={cn(
					"flex min-w-0 flex-col gap-4 overflow-y-auto py-4",
					split ? "w-[41%] pr-3 pl-6" : "mx-auto w-full max-w-2xl px-4",
					!cards.length && "my-auto text-center",
				)}
			>
				{children}
				{cards.length > 0 && (
					<ol
						aria-label="Tasks"
						onPointerEnter={holdOrder}
						onFocus={holdOrder}
						className="-mx-2 flex flex-col gap-0.5"
					>
						{cards.map((card, index) => {
							const expanded = compact && active === card;
							const source = card.evidence[0]!.source;
							return (
								<li
									key={card.id}
									className={cn(expanded && "bg-card border-border-subtle rounded-lg border")}
								>
									<div
										className={cn(
											expanded && ["flex items-center rounded-t-lg pr-1", sourceTint[source]],
										)}
									>
										<button
											type="button"
											data-qa-id={`home-task-${card.id}`}
											aria-current={active === card}
											aria-expanded={compact ? active === card : undefined}
											className={cn(
												"text-foreground/80 hover:bg-state-hover focus-visible:ring-ring aria-[current=true]:text-foreground flex w-full items-center gap-2 rounded-lg p-2 text-left focus-visible:ring-2 focus-visible:outline-none",
												compact ? "min-w-0 flex-1" : "aria-[current=true]:bg-state-selected-strong",
											)}
											onKeyDown={(event) => moveFocus(event, index, cards.length)}
											onClick={() => (expanded ? setSelected(null) : select(card.id))}
										>
											<SourceMark source={source} />
											<span className="flex-1">{card.title}</span>
											{!expanded && (
												<ChevronRightIcon
													className={cn("size-4 shrink-0", split && active !== card && "invisible")}
													aria-hidden
												/>
											)}
										</button>
									</div>
									{expanded && (
										<article
											aria-label={card.title}
											className="flex flex-col gap-3 p-3 [&_blockquote]:line-clamp-4"
										>
											<TaskBody card={card} />
										</article>
									)}
								</li>
							);
						})}
					</ol>
				)}
				{updates > 0 && (
					<Button
						variant="secondary"
						size="sm"
						data-qa-id="home-apply-updates"
						className="self-start"
						onClick={() => {
							setOrder([...byId.keys()]);
							select(ranked[0]!.id);
						}}
					>
						{updates} {updates === 1 ? "update" : "updates"}
					</Button>
				)}
			</div>
			{split && active && (
				<section
					key={active.id}
					aria-label="Task details"
					onPointerEnter={holdOrder}
					onFocus={holdOrder}
					className="min-w-0 flex-1 [scrollbar-width:thin] overflow-y-auto overscroll-contain py-4 pr-6"
				>
					<TaskCard card={active} />
				</section>
			)}
		</div>
	);
}
