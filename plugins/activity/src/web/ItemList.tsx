import { motion } from "motion/react";
import { type KeyboardEvent, type ReactNode, useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import type { WorkSessionsViewProps } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";

import { Tasks } from "../contracts";
import { closeRow, passFocusOn, rowButtons } from "./complete-row";
import { ItemCard } from "./ItemCard";
import type { Item, Section } from "./items";
import { reportFailure } from "./report-failure";
import { type Moves, slideOnMove } from "./section-moves";
import type { TaskStarts } from "./task-starts";

const PAGE_SIZE = 50;

/** Arrow keys go through every row of the tab, from one section into the next. */
function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
	const rows = rowButtons(event.currentTarget);
	const index = rows.indexOf(event.currentTarget);
	const destinations: Record<string, number> = {
		ArrowUp: index - 1,
		ArrowDown: index + 1,
		Home: 0,
		End: rows.length - 1,
	};
	const next = destinations[event.key];
	if (next === undefined) return;
	event.preventDefault();
	rows[next]?.focus();
}

export function ItemList({
	label,
	items: ranked,
	section,
	view,
	moves,
	starts,
	expandedId,
	onExpand,
	heading,
	collapsed = false,
	empty,
}: {
	readonly label: string;
	readonly items: readonly Item[];
	readonly section: Section;
	readonly view: WorkSessionsViewProps;
	readonly moves: Moves;
	readonly starts: TaskStarts;
	readonly expandedId: string | undefined;
	readonly onExpand: (id: string | undefined) => void;
	/** Shown until the last item has left, and `empty` from then on. */
	readonly heading?: ReactNode;
	/** Shows only the heading. */
	readonly collapsed?: boolean;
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
	// The person's own new task and what they just started go on top at once; a suggestion waits below.
	const goesOnTop = ({ card }: Item) =>
		section === "in-progress" || (section === "todo" && card?.manual);
	const added = ranked.filter((item) => goesOnTop(item) && !held.has(item.id)).map(({ id }) => id);
	const ids = new Set([...added, ...order, ...byId.keys()]);
	const items = Array.from(ids).flatMap((id) => byId.get(id) ?? []);
	const holdOrder = () => setOrder(items.map(({ id }) => id));
	/** To-do also stays put while focus is in it, such as when adding context for Kilo. */
	const hasReader = (list: Element | null) =>
		section === "todo" && !!list?.contains(document.activeElement);
	const shown = items.slice(0, limit);
	const settle = (id: string, row: HTMLElement) => {
		setCompleting((current) => new Map([...current].filter(([other]) => other !== id)));
		const list = row.parentElement;
		if (!list?.matches(":hover") && !hasReader(list)) setOrder([]);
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
	if (collapsed) return heading;
	return (
		<>
			{heading}
			<ol
				aria-label={label}
				className="-mx-3 flex flex-col gap-1"
				onPointerEnter={holdOrder}
				onFocus={holdOrder}
				// New tasks and changed sessions take their place once nobody is reading the list.
				onPointerLeave={({ currentTarget }) => {
					if (!completing.size && !hasReader(currentTarget)) setOrder([]);
				}}
				onBlur={({ currentTarget }) => {
					if (completing.size || currentTarget.matches(":hover")) return;
					if (!hasReader(currentTarget)) setOrder([]);
				}}
			>
				{shown.map((item) => (
					<ItemCard
						key={item.id}
						item={item}
						section={section}
						view={view}
						moves={moves}
						starts={starts}
						completing={completing.has(item.id)}
						onComplete={(row) => complete(item, row)}
						expanded={item.id === expandedId}
						onExpandedChange={(expanded) => onExpand(expanded ? item.id : undefined)}
						onKeyDown={moveFocus}
					/>
				))}
			</ol>
			{items.length > limit && (
				<motion.div className="self-center" {...slideOnMove(moves)}>
					<Button
						variant="ghost"
						size="sm"
						data-qa-id={`activity-show-more-${section}`}
						onClick={() => setLimit(limit + PAGE_SIZE)}
					>
						Show more
					</Button>
				</motion.div>
			)}
		</>
	);
}
