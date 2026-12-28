import { randomUUID } from "node:crypto";
import {
	evidenceLinks,
	MAX_EVIDENCE,
	type DiscoverySuggestion,
} from "@kilo-desktop/plugin-core/contracts";
import type { Card, Source } from "../contracts";

type Evidence = DiscoverySuggestion["evidence"];
const MAX_CARDS = 10;

/** Whether it cites an issue or pull request, not only the message asking for it. */
const citesWork = (evidence: Evidence) => evidence.some(({ source }) => source !== "slack");

/**
 * Suggestions are one task when they share a link. One message can ask for several
 * things, though, so between two that each cite work of their own, a message they
 * share (and whatever it links to) doesn't count.
 */
function sameTask(a: Evidence, b: Evidence) {
	const urls = new Set(b.map(({ url }) => url));
	const messages = new Set(
		citesWork(a) && citesWork(b)
			? a.filter(({ source, url }) => source === "slack" && urls.has(url)).map(({ url }) => url)
			: [],
	);
	const links = (evidence: Evidence) =>
		evidence.filter(({ url }) => !messages.has(url)).flatMap(evidenceLinks);
	const known = new Set(links(b));
	return links(a).some((url) => known.has(url));
}

/** A check can confirm an item by its link alone, without the fields its preview shows. */
function lacksPreview(item: DiscoverySuggestion["evidence"][number]) {
	return (item.source === "jira" && !item.issue) || (item.source === "github" && !item.item);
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
		const related = [...remaining, ...updates].filter((card) =>
			sameTask(card.evidence, proposal.evidence),
		);
		// A message behind several tasks belongs to none of them in particular.
		const split =
			!citesWork(proposal.evidence) &&
			related.filter(({ evidence }) => citesWork(evidence)).length > 1;
		const matches = split ? related.filter(({ evidence }) => !citesWork(evidence)) : related;
		// Naming a source's items again replaces the ones saved from it, so finished work leaves.
		const renewed = new Set(
			proposal.evidence
				.map(({ source }) => source)
				.filter((source) => source !== "slack" && checked.has(source)),
		);
		const cited = new Set(proposal.evidence.map(({ url }) => url));
		const kept = matches.flatMap((card) =>
			remaining.has(card)
				? card.evidence.filter(({ source, url }) => cited.has(url) || !renewed.has(source))
				: card.evidence,
		);
		for (const match of matches) {
			if (!remaining.delete(match)) updates.splice(updates.indexOf(match), 1);
		}
		const evidence = new Map(kept.map((item) => [item.url, item]));
		for (const item of proposal.evidence) {
			if (evidence.has(item.url) && lacksPreview(item)) continue;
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
			evidence: [...evidence.values()].slice(-MAX_EVIDENCE),
		});
	}
	const byScore = (a: Card, b: Card) => b.score - a.score;
	const unconfirmed = [...remaining]
		.filter((card) =>
			card.evidence.some((item) => !checked.has(item.source) || unread.has(item.url)),
		)
		.sort(byScore);
	// What this check found comes first: a task nobody rechecked only fills a free place.
	return [...updates, ...unconfirmed].slice(0, MAX_CARDS).sort(byScore);
}
