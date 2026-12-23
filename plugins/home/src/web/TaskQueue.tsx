import { ArrowUpRightIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import { type RendererKernel, useDomainObject, useKernel } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { Card } from "../contracts";
import { SourceMark, sourceTint, time } from "./Sources";

// Switching views unmounts Home. Keep only a cursor per window, never task content.
const positions = new WeakMap<RendererKernel, { id: string; top: number }>();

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

function TaskSources({ card }: { readonly card: Card }) {
	const os = useDomainObject(KernelOs);
	const [failed, setFailed] = useState<string>();
	const open = async (url: string) => {
		setFailed(undefined);
		const opened = await os?.methods.openExternal({ url }).catch(() => false);
		if (!opened) setFailed(url);
	};
	return (
		<Popover onOpenChange={() => setFailed(undefined)}>
			<PopoverTrigger
				data-qa-id={`home-sources-${card.id}`}
				render={<Button size="xs" variant="ghost" className="text-muted-foreground" />}
			>
				{card.evidence.length} {card.evidence.length === 1 ? "source" : "sources"}
				<ChevronDownIcon data-icon="inline-end" />
			</PopoverTrigger>
			<PopoverContent
				aria-label="Task sources"
				align="end"
				className="max-h-(--available-height) w-80 max-w-(--available-width) gap-0 overflow-y-auto p-1"
			>
				{card.evidence.map(({ source, url }, index) => {
					// Slack's permalink encodes the message timestamp in microseconds.
					const timestamp = url.match(/\/p(\d{13})\d{3}$/)?.[1];
					const sent = timestamp && time.format(Number(timestamp));
					return (
						<div key={url}>
							<Button
								variant="ghost"
								className="h-auto w-full justify-start gap-2.5 rounded-md px-2.5 py-2 text-left whitespace-normal"
								disabled={!os}
								title={url}
								data-qa-id={`home-evidence-${card.id}-${index}`}
								onClick={() => void open(url)}
							>
								<SourceMark source={source} />
								<span className="min-w-0 flex-1 wrap-anywhere">
									<span className="flex flex-wrap items-baseline justify-between gap-x-2">
										{source === "slack" ? "Slack thread" : `Jira ${url.split("/").at(-1)}`}
										{sent && (
											<span className="text-muted-foreground text-xs font-normal tabular-nums">
												{sent}
											</span>
										)}
									</span>
									<span className="text-muted-foreground block text-xs font-normal">
										{new URL(url).hostname}
									</span>
								</span>
								<ArrowUpRightIcon aria-hidden className="text-muted-foreground" />
							</Button>
							{failed === url && (
								<p role="alert" className="text-destructive px-2.5 pb-2 text-xs">
									Could not open the link. Try again.
								</p>
							)}
						</div>
					);
				})}
			</PopoverContent>
		</Popover>
	);
}

function TaskCard({ card, active }: { readonly card: Card; readonly active: boolean }) {
	const source = card.evidence[0]!.source;
	return (
		<article
			aria-label={card.title}
			className={cn(
				"bg-card overflow-hidden rounded-lg border",
				active ? "border-foreground/20" : "border-border-subtle",
			)}
		>
			<header className={cn("flex items-start gap-2 py-2 pr-2 pl-3.5", sourceTint[source])}>
				<SourceMark source={source} className="mt-1" />
				<h2 className="min-w-0 flex-1 py-0.5 font-semibold text-pretty">{card.title}</h2>
				<TaskSources card={card} />
			</header>
			<p className="text-foreground/85 px-3.5 py-3">{card.why}</p>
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
	const stack = useRef<HTMLElement>(null);
	const [compact, setCompact] = useState(false);
	const [selected, setSelected] = useState<string | null | undefined>(
		() => positions.get(kernel)?.id,
	);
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
	useLayoutEffect(() => {
		const saved = positions.get(kernel);
		if (split && stack.current && saved && cards.some((card) => card.id === saved.id)) {
			stack.current.scrollTop = saved.top;
		}
	}, [kernel, cards, split]);
	function select(id: string) {
		positions.set(kernel, { id, top: stack.current?.scrollTop ?? 0 });
		setSelected(id);
	}
	function syncSelection() {
		const element = stack.current;
		// A row click can land at the scroll limit with several cards still visible.
		if (!element || element.scrollTop === positions.get(kernel)?.top) return;
		const atEnd = element.scrollHeight - element.clientHeight - element.scrollTop < 1;
		const top = element.getBoundingClientRect().top + 48;
		const current = atEnd
			? cards.at(-1)
			: cards.find((_, i) => element.children[i]!.getBoundingClientRect().bottom > top);
		if (current) select(current.id);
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
											onClick={() => {
												if (expanded) {
													setSelected(null);
													return;
												}
												stack.current?.children[index]?.scrollIntoView({ block: "start" });
												select(card.id);
											}}
										>
											<SourceMark source={source} />
											<span className="flex-1">{card.title}</span>
											{compact && active !== card && (
												<ChevronRightIcon className="size-4 shrink-0" aria-hidden />
											)}
										</button>
										{expanded && <TaskSources card={card} />}
									</div>
									{expanded && (
										<article aria-label={card.title} className="text-foreground/85 p-3">
											{card.why}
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
							stack.current?.scrollTo({ top: 0 });
							select(ranked[0]!.id);
						}}
					>
						{updates} {updates === 1 ? "update" : "updates"}
					</Button>
				)}
			</div>
			{split && (
				<section
					aria-label="Evidence"
					ref={stack}
					onScroll={syncSelection}
					onPointerEnter={holdOrder}
					onFocus={holdOrder}
					className="grid min-w-0 flex-1 scroll-pt-4 [scrollbar-width:thin] auto-rows-max gap-3 overflow-y-auto overscroll-contain py-4 pr-6"
				>
					{cards.map((card) => (
						<TaskCard key={card.id} card={card} active={active === card} />
					))}
				</section>
			)}
		</div>
	);
}
