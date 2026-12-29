import { type KeyboardEvent, type ReactNode, useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import type { WorkSessionsViewProps } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";

import { Tasks } from "../contracts";
import { closeRow, passFocusOn } from "./complete-row";
import { ItemCard } from "./ItemCard";
import type { Item, Tab } from "./items";
import { reportFailure } from "./report-failure";

const PAGE_SIZE = 50;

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
		?.querySelectorAll<HTMLButtonElement>("[data-item-main]")
		[next]?.focus();
}

export function ItemList({
	label,
	items: ranked,
	tab,
	view,
	expandedId,
	onExpand,
	empty,
}: {
	readonly label: string;
	readonly items: readonly Item[];
	readonly tab: Tab;
	readonly view: WorkSessionsViewProps;
	readonly expandedId: string | undefined;
	readonly onExpand: (id: string | undefined) => void;
	/** Shown once the last item has left. */
	readonly empty?: ReactNode;
}) {
	const tasks = useDomainObject(Tasks);
	// Hold only the visible order while reading. Content and removals always come from the items.
	const [order, setOrder] = useState<readonly string[]>([]);
	const [limit, setLimit] = useState(PAGE_SIZE);
	// Items just checked off, as they were: already done, and here only until their row has closed.
	const [completing, setCompleting] = useState<ReadonlyMap<string, Item>>(new Map());
	const byId = new Map([...ranked.map((item) => [item.id, item] as const), ...completing]);
	const held = new Set(order);
	// The person's own new task goes on top at once; a suggestion waits below.
	const added = ranked.filter(({ id, card }) => card?.manual && !held.has(id)).map(({ id }) => id);
	const ids = new Set([...added, ...order, ...byId.keys()]);
	const items = Array.from(ids).flatMap((id) => byId.get(id) ?? []);
	const rank = new Map(ranked.map(({ id }, index) => [id, index]));
	const updates = items
		.filter(({ id }) => rank.has(id) && !completing.has(id))
		.filter(({ id }, index) => rank.get(id)! < index).length;
	const holdOrder = () => setOrder(items.map(({ id }) => id));
	const shown = items.slice(0, limit);
	const settle = (id: string, row: HTMLElement) => {
		setCompleting((current) => new Map([...current].filter(([other]) => other !== id)));
		if (tab !== "todo" && !row.parentElement?.matches(":hover")) setOrder([]);
	};
	const complete = (item: Item, row: HTMLElement) => {
		if (!tasks || completing.has(item.id)) return;
		holdOrder();
		setCompleting((current) => new Map([...current, [item.id, item]]));
		const closing = closeRow(row);
		Promise.all([
			tasks.methods.setArchived({ id: item.id, archived: true }),
			closing.finished,
		]).then(
			() => {
				passFocusOn(row);
				settle(item.id, row);
			},
			(error: unknown) => {
				closing.cancel();
				settle(item.id, row);
				reportFailure("Could not mark this done")(error);
			},
		);
	};
	if (!items.length) return empty;
	return (
		<>
			<ol
				aria-label={label}
				className="-mx-3 flex flex-col gap-1"
				onPointerEnter={holdOrder}
				onFocus={holdOrder}
				// Sessions move up whenever they change, so other lists settle once the pointer leaves.
				onPointerLeave={tab === "todo" || completing.size > 0 ? undefined : () => setOrder([])}
			>
				{shown.map((item, index) => (
					<ItemCard
						key={item.id}
						item={item}
						tab={tab}
						view={view}
						completing={completing.has(item.id)}
						onComplete={(row) => complete(item, row)}
						expanded={item.id === expandedId}
						onExpandedChange={(expanded) => onExpand(expanded ? item.id : undefined)}
						onKeyDown={(event) => moveFocus(event, index, shown.length)}
					/>
				))}
			</ol>
			{tab === "todo" && updates > 0 && (
				<Button
					variant="secondary"
					size="sm"
					data-qa-id="activity-apply-updates"
					className="self-center"
					onClick={() => {
						setOrder(ranked.map(({ id }) => id));
						onExpand(ranked[0]!.id);
					}}
				>
					{updates} {updates === 1 ? "update" : "updates"}
				</Button>
			)}
			{items.length > limit && (
				<Button
					variant="ghost"
					size="sm"
					data-qa-id="activity-show-more"
					className="self-center"
					onClick={() => setLimit(limit + PAGE_SIZE)}
				>
					Show more
				</Button>
			)}
		</>
	);
}
