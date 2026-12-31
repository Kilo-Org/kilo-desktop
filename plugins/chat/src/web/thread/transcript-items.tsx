import { useContext, useLayoutEffect, useState, type FC, type ReactNode } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";

import {
	TranscriptItem,
	type ComposerContext,
	type TranscriptItemStateProps,
	type TranscriptTimelineEntry,
} from "../../contracts";
import { ComposerContextContext } from "../composer/composer-actions";

const EMPTY_ENTRIES: readonly TranscriptTimelineEntry[] = [];

const EntriesPublisher: FC<{
	readonly contributionKey: string;
	readonly entries: readonly TranscriptTimelineEntry[];
	readonly onPublish: (key: string, entries: readonly TranscriptTimelineEntry[] | null) => void;
}> = ({ contributionKey, entries, onPublish }) => {
	useLayoutEffect(() => {
		onPublish(contributionKey, entries);
	}, [contributionKey, entries, onPublish]);

	useLayoutEffect(() => () => onPublish(contributionKey, null), [contributionKey, onPublish]);

	return null;
};

const ContributorCollector: FC<{
	readonly contribution: Contribution<typeof TranscriptItem>;
	readonly context: ComposerContext;
	readonly onPublish: (key: string, entries: readonly TranscriptTimelineEntry[] | null) => void;
}> = ({ contribution, context, onPublish }) => {
	if (!contribution.implementation) return null;
	return (
		<RenderContribution<TranscriptItemStateProps>
			contribution={contribution}
			select={() => contribution.implementation!.State}
			props={{
				context,
				children: (entries) => (
					<EntriesPublisher
						contributionKey={contribution.key}
						entries={entries}
						onPublish={onPublish}
					/>
				),
			}}
		/>
	);
};

/**
 * Collects chronological `kilo.chat/transcript-item` entries from active
 * contributions for this composer's chat and passes them sorted by `createdAt`.
 * Each contributor runs in a sibling subtree so the transcript itself stays
 * under `kilo.chat`'s SDK context and error boundary.
 */
export const TranscriptItemsReader: FC<{
	readonly children: (entries: readonly TranscriptTimelineEntry[]) => ReactNode;
}> = ({ children }) => {
	const context = useContext(ComposerContextContext);
	const contributions = useExtensions(TranscriptItem);
	const [byContributor, setByContributor] = useState<
		ReadonlyMap<string, readonly TranscriptTimelineEntry[]>
	>(() => new Map());

	const onPublish = (key: string, entries: readonly TranscriptTimelineEntry[] | null) => {
		setByContributor((current) => {
			if (entries === null) {
				if (!current.has(key)) return current;
				const next = new Map(current);
				next.delete(key);
				return next;
			}
			if (current.get(key) === entries) return current;
			const next = new Map(current);
			next.set(key, entries);
			return next;
		});
	};

	const mergedEntries = (() => {
		if (!context || contributions.length === 0) return EMPTY_ENTRIES;
		const activeKeys = new Set<string>(contributions.map((c) => c.key));
		const all: TranscriptTimelineEntry[] = [];
		for (const [key, entries] of byContributor) {
			if (activeKeys.has(key)) all.push(...entries);
		}
		if (all.length <= 1) return all;
		return all.toSorted((left, right) => left.createdAt - right.createdAt);
	})();

	return (
		<>
			{context
				? contributions.map((contribution) => (
						<ContributorCollector
							key={contribution.key}
							contribution={contribution}
							context={context}
							onPublish={onPublish}
						/>
					))
				: null}
			{children(mergedEntries)}
		</>
	);
};
