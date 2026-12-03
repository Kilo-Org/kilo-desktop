import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@kilo-desktop/ui/components/input-group";
import { Kbd } from "@kilo-desktop/ui/components/kbd";
import { ToggleGroup, ToggleGroupItem } from "@kilo-desktop/ui/components/toggle-group";

import type { BoardChip, BoardFilter } from "./board-insights";

/** Search and quick views appear once a board is this busy; smaller boards read top to bottom. */
export const SEARCH_FROM_POSTS = 20;

const CHIP_LABELS: Record<BoardChip, string> = {
	all: "All",
	"needs-you": "Needs you",
	blocking: "Blocking",
	mentions: "Mentions me",
};

/** The board's search box (⌘F focuses it) and quick views, built purely from shadcn components. */
export function BoardSearch({
	filter,
	onChange,
	counts,
	active,
}: {
	readonly filter: BoardFilter;
	readonly onChange: (next: BoardFilter) => void;
	readonly counts: Readonly<Partial<Record<BoardChip, number>>>;
	/** The pane is in front, so ⌘F is for it. */
	readonly active: boolean;
}) {
	const input = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (!active) return;
		const focusSearch = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
				event.preventDefault();
				input.current?.focus();
			}
		};
		window.addEventListener("keydown", focusSearch);
		return () => window.removeEventListener("keydown", focusSearch);
	}, [active]);

	return (
		<div className="flex shrink-0 flex-col gap-2 px-3.5 pt-2.5" data-qa-id="swarm-board-search">
			<InputGroup>
				<InputGroupAddon align="inline-start">
					<SearchIcon aria-hidden />
				</InputGroupAddon>
				<InputGroupInput
					ref={input}
					type="search"
					className="[&::-webkit-search-cancel-button]:hidden"
					placeholder="Search posts, agents, #refs"
					aria-label="Search the board"
					value={filter.query}
					onChange={(event) => onChange({ ...filter, query: event.target.value })}
					onKeyDown={(event) => {
						if (event.key === "Escape" && filter.query) {
							event.stopPropagation();
							onChange({ ...filter, query: "" });
						}
					}}
					data-qa-id="swarm-board-search-input"
				/>
				<InputGroupAddon align="inline-end">
					{filter.query ? (
						<InputGroupButton
							size="icon-xs"
							variant="ghost"
							aria-label="Clear search"
							onClick={() => onChange({ ...filter, query: "" })}
						>
							<XIcon />
						</InputGroupButton>
					) : (
						<Kbd>⌘F</Kbd>
					)}
				</InputGroupAddon>
			</InputGroup>
			<ToggleGroup
				variant="outline"
				size="sm"
				spacing={1.5}
				className="flex-wrap"
				aria-label="Show"
				value={[filter.chip]}
				onValueChange={(values) => {
					const next = values[0] as BoardChip | undefined;
					if (next) onChange({ ...filter, chip: next });
				}}
			>
				{(Object.keys(CHIP_LABELS) as BoardChip[]).map((chip) => {
					const count = counts[chip];
					return (
						<ToggleGroupItem
							key={chip}
							value={chip}
							className="h-6 rounded-full px-2.5 text-xs"
							data-qa-id="swarm-board-chip"
							data-chip={chip}
						>
							{CHIP_LABELS[chip]}
							{count ? ` · ${count}` : ""}
						</ToggleGroupItem>
					);
				})}
			</ToggleGroup>
		</div>
	);
}
