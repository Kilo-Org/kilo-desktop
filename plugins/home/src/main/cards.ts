import { randomUUID } from "node:crypto";
import type { DiscoverySuggestion } from "@kilo-desktop/plugin-core/contracts";
import type { Card, Source } from "../contracts";

function references({ evidence }: DiscoverySuggestion) {
	return evidence.flatMap((item) =>
		item.source === "slack" && item.linkedJiraUrl ? [item.url, item.linkedJiraUrl] : [item.url],
	);
}

/** A failed source keeps its last checkpoint. A completed one drops the tasks it reread and left out. */
export function reconcile(
	cards: Card[],
	proposals: DiscoverySuggestion[],
	completed: Source[],
	unchecked: string[] = [],
): Card[] {
	const remaining = new Set(cards);
	const checked = new Set(completed);
	const unread = new Set(unchecked);
	const updates: Card[] = [];
	for (const proposal of proposals.toSorted((a, b) => a.score - b.score)) {
		const refs = new Set(references(proposal));
		const matches = [...remaining, ...updates].filter((card) =>
			references(card).some((ref) => refs.has(ref)),
		);
		for (const match of matches) {
			if (!remaining.delete(match)) updates.splice(updates.indexOf(match), 1);
		}
		const evidence = new Map(
			matches.flatMap((card) => card.evidence).map((item) => [item.url, item]),
		);
		for (const item of proposal.evidence) {
			const prior = evidence.get(item.url);
			if (item.source === "jira" && !item.issue && prior?.source === "jira") continue;
			evidence.set(item.url, item);
		}
		const chosen = matches.find((card) => card.workspaceChosen);
		const message = proposal.message ?? matches.find((card) => card.message)?.message;
		updates.push({
			...proposal,
			...(message && { message }),
			...(chosen && { workspaceId: chosen.workspaceId, workspaceChosen: true }),
			id: matches[0]?.id ?? randomUUID(),
			updatedAt: Date.now(),
			evidence: [...evidence.values()].slice(-6),
		});
	}
	return [
		...updates,
		...[...remaining].filter((card) =>
			card.evidence.some((item) => !checked.has(item.source) || unread.has(item.url)),
		),
	]
		.sort((a, b) => b.score - a.score)
		.slice(0, 10);
}
