import { AtSignIcon } from "lucide-react";
import { useEffect, useState, type FC } from "react";

import { useExtensions } from "@kilo-desktop/kernel/web";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import {
	ComposerMention,
	type ComposerContext,
	type IconComponent,
	type MentionItem,
} from "../../contracts";
import type { DirectiveFormatter } from "./directive";
import { ComposerTypeahead, wordTrigger, type TypeaheadItem } from "./editor/composer-typeahead";
import { mentionType, type MentionSource } from "./mention-codec";

/** The window's mention sources: `composer-mention` contributions bound here. */
export function useMentionSources(): readonly MentionSource[] {
	const contributions = useExtensions(ComposerMention);
	return contributions.flatMap((contribution) =>
		contribution.implementation
			? [
					{
						key: contribution.key,
						trigger: contribution.metadata.trigger,
						title: contribution.metadata.title,
						implementation: contribution.implementation,
					},
				]
			: [],
	);
}

const MAX_CACHED_QUERIES = 50;

type Items = readonly TypeaheadItem[];

/** Search answers by query for one composer context, and the latest answer (shown while the next loads). */
interface Answers {
	readonly contextKey: string;
	readonly byQuery: ReadonlyMap<string, Items>;
	readonly latest: Items;
}

const NO_ITEMS: Items = [];
const noAnswers = (contextKey: string): Answers => ({
	contextKey,
	byQuery: new Map(),
	latest: NO_ITEMS,
});

function withAnswer(answers: Answers, contextKey: string, query: string, items: Items): Answers {
	const previous = answers.contextKey === contextKey ? answers.byQuery : new Map<string, Items>();
	const byQuery = new Map(previous.size >= MAX_CACHED_QUERIES ? [] : previous);
	byQuery.set(query, items);
	return { contextKey, byQuery, latest: items };
}

/**
 * A source's items for the query typed after its trigger: an unseen query
 * starts a search (cancelling the one before) and the latest results show
 * until it answers; answers are kept per query while the composer's folder
 * stays the same.
 */
export function useMentionItems(
	source: MentionSource,
	context: Omit<ComposerContext, "chatId">,
	query: string | null,
): { items: Items; isLoading: boolean } {
	const contextKey = `${context.workSessionId}\n${context.directory}\n${context.workspaceFolders.map((folder) => folder.path).join("\n")}`;
	const latestContext = useLatestRef(context);
	const [answers, setAnswers] = useState<Answers>(() => noAnswers(contextKey));
	const current = answers.contextKey === contextKey ? answers : noAnswers(contextKey);
	const cached = query === null ? undefined : current.byQuery.get(query);
	const needsSearch = query !== null && cached === undefined;

	const type = mentionType(source.key);
	useEffect(() => {
		if (!needsSearch || query === null) return;
		const controller = new AbortController();
		const toItem = (item: MentionItem): TypeaheadItem => ({
			id: item.id,
			type,
			label: item.label,
			...(item.detail ? { description: item.detail } : {}),
			...(item.icon ? { icon: item.icon } : {}),
		});
		const answer = (items: Items) => {
			if (controller.signal.aborted) return;
			setAnswers((previous) => withAnswer(previous, contextKey, query, items));
		};
		void Promise.resolve()
			.then(() =>
				source.implementation.search(query, {
					...latestContext.current,
					signal: controller.signal,
				}),
			)
			.then(
				(items) => answer(items.map(toItem)),
				(error: unknown) => {
					if (!controller.signal.aborted) {
						console.warn(`[kilo.chat] ${source.key} could not search mentions`, error);
					}
					answer(NO_ITEMS);
				},
			);
		return () => controller.abort();
	}, [contextKey, latestContext, needsSearch, query, source, type]);

	return { items: cached ?? current.latest, isLoading: needsSearch };
}

const MentionTrigger: FC<{
	source: MentionSource;
	context: Omit<ComposerContext, "chatId">;
	formatter: DirectiveFormatter;
}> = ({ source, context, formatter }) => {
	const [query, setQuery] = useState<string | null>(null);
	const { items, isLoading } = useMentionItems(source, context, query);
	const SourceIcon: IconComponent = source.implementation.icon ?? AtSignIcon;
	const noun = source.title.toLocaleLowerCase();
	return (
		<ComposerTypeahead
			label={source.title}
			triggerFn={wordTrigger(source.trigger)}
			onQueryChange={setQuery}
			itemsFor={() => items}
			onPick={() => ({ kind: "insert" })}
			formatter={formatter}
			isLoading={isLoading}
			fallbackIcon={SourceIcon}
			emptyLabel={`No matching ${noun}`}
			loadingLabel={`Loading ${noun}…`}
		/>
	);
};

/** One menu per mention source, opened by its trigger. */
export const MentionTriggers: FC<{
	sources: readonly MentionSource[];
	context: Omit<ComposerContext, "chatId">;
	formatter: DirectiveFormatter;
}> = ({ sources, context, formatter }) => (
	<>
		{sources.map((source) => (
			<MentionTrigger key={source.key} source={source} context={context} formatter={formatter} />
		))}
	</>
);
