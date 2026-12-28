import {
	arrangementIdOf,
	type PaneArrangementId,
	type PaneArrangementImplementation,
	type PaneArrangementMetadata,
} from "../../contracts";

export interface PaneArrangementContribution {
	readonly key: string;
	readonly metadata: PaneArrangementMetadata;
	readonly implementation?: PaneArrangementImplementation;
}

export interface ResolvedPaneArrangement {
	readonly id: PaneArrangementId;
	readonly title: string;
	readonly isDefault: boolean;
	readonly implementation: PaneArrangementImplementation;
}

/**
 * Implemented `kilo.work-sessions/pane-arrangement` contributions ordered by
 * `metadata.order` and deduplicated by persisted arrangement id (first wins).
 */
export function resolvePaneArrangements(
	entries: readonly PaneArrangementContribution[],
): ResolvedPaneArrangement[] {
	const resolved: ResolvedPaneArrangement[] = [];
	const seenIds = new Set<string>();
	const sorted = [...entries]
		.filter((entry) => entry.implementation !== undefined)
		.sort((a, b) => a.metadata.order - b.metadata.order);
	for (const entry of sorted) {
		if (!entry.implementation) continue;
		const id = arrangementIdOf(entry);
		if (seenIds.has(id)) continue;
		seenIds.add(id);
		resolved.push({
			id,
			title: entry.metadata.title,
			isDefault: entry.metadata.isDefault,
			implementation: entry.implementation,
		});
	}
	return resolved;
}

/**
 * Resolves a session's saved arrangement against available contributions:
 * exact id match → first `isDefault` contribution → first ordered contribution
 * → `"tiles"` when no arrangement is contributed at all.
 */
export function resolveActivePaneArrangement(
	entries: readonly PaneArrangementContribution[],
	savedArrangement: PaneArrangementId,
): {
	readonly options: readonly ResolvedPaneArrangement[];
	readonly active: ResolvedPaneArrangement | undefined;
	readonly effectiveId: PaneArrangementId;
} {
	const options = resolvePaneArrangements(entries);
	const active =
		options.find((option) => option.id === savedArrangement) ??
		options.find((option) => option.isDefault) ??
		options[0];
	return {
		options,
		active,
		effectiveId: active?.id ?? "tiles",
	};
}
