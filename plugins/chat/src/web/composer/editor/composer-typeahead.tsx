import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { MenuOption } from "@lexical/react/LexicalMenuOption";
import {
	LexicalTypeaheadMenuPlugin,
	type MenuTextMatch,
	type TriggerFn,
} from "@lexical/react/LexicalTypeaheadMenuPlugin";
import { $createTextNode, $isTextNode, COMMAND_PRIORITY_CRITICAL, type TextNode } from "lexical";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { menuRow, menuSeparator, menuSurface } from "@kilo-desktop/ui/lib/menu-styles";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { IconComponent } from "../../../contracts";
import type { DirectiveFormatter, DirectiveItem } from "../directive";
import { $createDirectiveNode } from "./directive-node";
import { $readEditorText } from "./editor-text";

/** A row in a composer menu: a slash command or a mention source's item. */
export interface TypeaheadItem extends DirectiveItem {
	readonly description?: string | undefined;
	readonly icon?: IconComponent | undefined;
}

/** A group of rows the menu can be browsed by before anything is typed. */
export interface TypeaheadCategory {
	readonly id: string;
	readonly label: string;
	readonly icon?: IconComponent | undefined;
}

/**
 * What picking a row does: leave its chip in place of what was typed
 * (`insert`), or remove what was typed and run something (`run`), which
 * happens once the editor has settled.
 */
export type TypeaheadPick =
	| { readonly kind: "insert" }
	| { readonly kind: "run"; readonly run: () => void };

type Entry =
	| { readonly kind: "item"; readonly item: TypeaheadItem }
	| { readonly kind: "category"; readonly category: TypeaheadCategory }
	| { readonly kind: "back" };

class TypeaheadOption extends MenuOption {
	readonly entry: Entry;

	constructor(key: string, entry: Entry) {
		super(key);
		this.entry = entry;
	}
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const wordTriggers = new Map<string, TriggerFn>();

/**
 * Opens on `trigger` at the start of a word, up to the caret: the query is
 * what follows it, until whitespace.
 */
export function wordTrigger(trigger: string): TriggerFn {
	let match = wordTriggers.get(trigger);
	if (!match) {
		const pattern = new RegExp(`(^|\\s)(${escapeRegExp(trigger)}(\\S*))$`, "u");
		match = (text: string): MenuTextMatch | null => {
			const found = pattern.exec(text);
			if (!found) return null;
			return {
				leadOffset: found.index + found[1]!.length,
				matchingString: found[3]!,
				replaceableString: found[2]!,
			};
		};
		wordTriggers.set(trigger, match);
	}
	return match;
}

const LEADING_SLASH_QUERY = /^\/\S*$/u;

/** Opens only while the whole draft is `/` or `/name`, as VS Code's slash menu does. */
export const leadingSlashTrigger: TriggerFn = (text, editor) => {
	if (!LEADING_SLASH_QUERY.test(text)) return null;
	if (editor.getEditorState().read($readEditorText) !== text) return null;
	return { leadOffset: 0, matchingString: text.slice(1), replaceableString: text };
};

export interface ComposerTypeaheadProps {
	readonly triggerFn: TriggerFn;
	/** The query as it is typed; null while the menu is closed. Must keep its identity. */
	readonly onQueryChange?: ((query: string | null) => void) | undefined;
	/** Browsed before anything is typed, when there are any. */
	readonly categories?: readonly TypeaheadCategory[] | undefined;
	/** The rows for `query`, or for a category being browsed. */
	readonly itemsFor: (query: string, categoryId: string | null) => readonly TypeaheadItem[];
	readonly onPick: (item: TypeaheadItem) => TypeaheadPick;
	/** Writes a picked row's chip. */
	readonly formatter: DirectiveFormatter;
	readonly isLoading?: boolean | undefined;
	readonly fallbackIcon: IconComponent;
	readonly emptyLabel?: string | undefined;
	readonly loadingLabel?: string | undefined;
	readonly label: string;
}

/**
 * A composer menu over Lexical's typeahead: it opens while `triggerFn`
 * matches the text before the caret and lists `itemsFor` the query, or the
 * categories to browse when nothing is typed yet (with a row back out of
 * one). The editor keeps focus: arrows move the highlight, Enter or Tab
 * picks, Escape closes. Its priority is above the composer's own keys, so
 * an open menu takes Enter first; with nothing listed, Enter sends.
 *
 * It renders above the composer shell it sits in (absolutely positioned),
 * not at the caret.
 */
export function ComposerTypeahead({
	triggerFn,
	onQueryChange,
	categories = [],
	itemsFor,
	onPick,
	formatter,
	isLoading = false,
	fallbackIcon,
	emptyLabel = "No matching items",
	loadingLabel = "Loading…",
	label,
}: ComposerTypeaheadProps) {
	const [editor] = useLexicalComposerContext();
	const [query, setQuery] = useState<string | null>(null);
	const [categoryId, setCategoryId] = useState<string | null>(null);
	const browsing = query === "" && categories.length > 1;

	const reportQuery = (next: string | null) => {
		setQuery(next);
		if (next === null) setCategoryId(null);
		onQueryChange?.(next);
	};

	const options: TypeaheadOption[] = [];
	if (query !== null) {
		if (browsing && categoryId === null) {
			for (const category of categories) {
				options.push(
					new TypeaheadOption(`category:${category.id}`, { kind: "category", category }),
				);
			}
		} else {
			if (browsing) options.push(new TypeaheadOption("back", { kind: "back" }));
			for (const item of itemsFor(query, browsing ? categoryId : null)) {
				options.push(new TypeaheadOption(`${item.type}:${item.id}`, { kind: "item", item }));
			}
		}
	}

	const onSelectOption = (
		option: TypeaheadOption,
		typed: TextNode | null,
		closeMenu: () => void,
	) => {
		const { entry } = option;
		if (entry.kind === "category") {
			setCategoryId(entry.category.id);
			return;
		}
		if (entry.kind === "back") {
			setCategoryId(null);
			return;
		}
		const pick = onPick(entry.item);
		if (pick.kind === "insert" && typed) {
			const chip = $createDirectiveNode(entry.item, formatter.serialize(entry.item));
			typed.replace(chip);
			const next = chip.getNextSibling();
			if ($isTextNode(next) && next.getTextContent().startsWith(" ")) next.select(1, 1);
			else {
				const space = $createTextNode(" ");
				chip.insertAfter(space);
				space.select(1, 1);
			}
		} else if (pick.kind === "run") {
			typed?.remove();
			// Once this update has committed: running may rewrite the editor (a client command clears it).
			setTimeout(pick.run, 0);
		}
		closeMenu();
	};

	return (
		<LexicalTypeaheadMenuPlugin<TypeaheadOption>
			options={options}
			triggerFn={triggerFn}
			onQueryChange={reportQuery}
			onSelectOption={onSelectOption}
			commandPriority={COMMAND_PRIORITY_CRITICAL}
			menuRenderFn={(_anchor, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }) => (
				<TypeaheadPanel label={label} highlighted={selectedIndex}>
					{options.map((option, index) => (
						<TypeaheadRow
							key={option.key}
							option={option}
							index={index}
							highlighted={selectedIndex === index}
							fallbackIcon={fallbackIcon}
							onHighlight={() => setHighlightedIndex(index)}
							onPick={() => {
								setHighlightedIndex(index);
								selectOptionAndCleanUp(option);
								editor.focus();
							}}
						/>
					))}
					{options.length === 0 ? (
						<div className="text-muted-foreground px-2 py-1.5 text-sm">
							{isLoading ? loadingLabel : emptyLabel}
						</div>
					) : null}
				</TypeaheadPanel>
			)}
		/>
	);
}

function TypeaheadPanel({
	label,
	highlighted,
	children,
}: {
	label: string;
	highlighted: number | null;
	children: ReactNode;
}) {
	const listRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (highlighted === null) return;
		listRef.current
			?.querySelector(`[data-index="${highlighted}"]`)
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [highlighted]);
	return (
		<div
			data-slot="composer-typeahead"
			className={cn(
				menuSurface,
				"absolute start-0 bottom-full z-50 mb-2 flex max-h-[min(20rem,calc(100dvh-14rem))] w-full flex-col overflow-hidden",
			)}
			// Keeps the editor focused while a row is clicked.
			onMouseDown={(event) => event.preventDefault()}
		>
			<div
				ref={listRef}
				role="listbox"
				aria-label={label}
				className="scroll-fade-y min-h-0 overflow-x-hidden overflow-y-auto p-1"
			>
				{children}
			</div>
		</div>
	);
}

function TypeaheadRow({
	option,
	index,
	highlighted,
	fallbackIcon: FallbackIcon,
	onHighlight,
	onPick,
}: {
	option: TypeaheadOption;
	index: number;
	highlighted: boolean;
	fallbackIcon: IconComponent;
	onHighlight: () => void;
	onPick: () => void;
}) {
	const { entry } = option;
	const rowClass = cn(menuRow, "w-full cursor-pointer text-start", highlighted && "bg-accent");
	const common = {
		ref: option.setRefElement,
		id: `typeahead-item-${index}`,
		"data-index": index,
		role: "option",
		"aria-selected": highlighted,
		onMouseEnter: onHighlight,
		onClick: onPick,
	} as const;
	if (entry.kind === "back") {
		return (
			<>
				<div {...common} className={cn(rowClass, "text-muted-foreground")}>
					<ChevronLeftIcon className="size-3.5" />
					Back
				</div>
				<div className={menuSeparator} />
			</>
		);
	}
	if (entry.kind === "category") {
		const Icon = entry.category.icon ?? FallbackIcon;
		return (
			<div {...common} className={cn(rowClass, "justify-between")}>
				<span className="flex min-w-0 items-center gap-2">
					<Icon className="size-3.5" />
					{entry.category.label}
				</span>
				<ChevronRightIcon className="size-3.5" />
			</div>
		);
	}
	const Icon = entry.item.icon ?? FallbackIcon;
	return (
		<div {...common} className={rowClass}>
			<Icon className="size-3.5 shrink-0" />
			<span className="shrink-0 font-medium">{entry.item.label}</span>
			{entry.item.description ? (
				<span className="text-muted-foreground min-w-0 truncate text-xs">
					{entry.item.description}
				</span>
			) : null}
		</div>
	);
}
