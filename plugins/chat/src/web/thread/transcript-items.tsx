import { useContext, type FC, type ReactNode } from "react";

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

function accumulateEntries(
	contributions: readonly Contribution<typeof TranscriptItem>[],
	index: number,
	context: ComposerContext,
	accumulated: readonly TranscriptTimelineEntry[],
	renderAll: (entries: readonly TranscriptTimelineEntry[]) => ReactNode,
): ReactNode {
	if (index >= contributions.length) {
		if (accumulated.length <= 1) return renderAll(accumulated);
		const sorted = accumulated.toSorted((left, right) => left.createdAt - right.createdAt);
		return renderAll(sorted);
	}
	const contribution = contributions[index]!;
	if (!contribution.implementation) {
		return accumulateEntries(contributions, index + 1, context, accumulated, renderAll);
	}
	return (
		<RenderContribution<TranscriptItemStateProps>
			key={contribution.key}
			contribution={contribution}
			select={() => contribution.implementation!.State}
			props={{
				context,
				children: (entries) =>
					accumulateEntries(
						contributions,
						index + 1,
						context,
						entries.length > 0 ? [...accumulated, ...entries] : accumulated,
						renderAll,
					),
			}}
		/>
	);
}

/**
 * Collects chronological `kilo.chat/transcript-item` entries from active
 * contributions for this composer's chat and passes them sorted by `createdAt`.
 */
export const TranscriptItemsReader: FC<{
	readonly children: (entries: readonly TranscriptTimelineEntry[]) => ReactNode;
}> = ({ children }) => {
	const context = useContext(ComposerContextContext);
	const contributions = useExtensions(TranscriptItem);
	if (!context || contributions.length === 0) {
		return children(EMPTY_ENTRIES);
	}
	return accumulateEntries(contributions, 0, context, EMPTY_ENTRIES, children);
};
