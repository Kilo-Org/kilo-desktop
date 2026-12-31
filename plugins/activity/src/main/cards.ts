import { randomUUID } from "node:crypto";
import {
	discoveryEvidence,
	evidenceLinks,
	MAX_EVIDENCE,
	type DiscoveryFinished,
	type DiscoverySuggestion,
} from "@kilo-desktop/plugin-core/contracts";
import type { ActivityState, Card, Source } from "../contracts";

type Evidence = DiscoverySuggestion["evidence"];
/** As many suggestions as To-do holds, and as a check rereads. */
export const MAX_CARDS = 10;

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

/** Tasks that are no longer open suggestions. Checks leave them alone and don't suggest them again. */
export function heldCards({ cards, snoozed }: Pick<ActivityState, "cards" | "snoozed">): Card[] {
	return cards.filter(
		(card) =>
			card.manual ||
			card.reopened ||
			card.workSessionId ||
			card.archivedAt !== undefined ||
			snoozed[card.id],
	);
}

/** Suggestions the person has done nothing with yet. */
export function openCards(state: Pick<ActivityState, "cards" | "snoozed">): Card[] {
	const held = new Set(heldCards(state));
	return state.cards.filter((card) => !held.has(card));
}

/** The links a check can leave out. A message can ask for more, so it counts only on its own. */
export function handledLinks(held: readonly Card[]) {
	return held.flatMap(({ evidence }) => {
		const work = evidence.filter(({ source }) => source !== "slack");
		return (work.length ? work : evidence).map(({ source, url }) => ({ source, url }));
	});
}

/** What a suggestion still asks for beyond the held tasks, or null when they cover it. */
function beyond(held: readonly Card[], proposal: DiscoverySuggestion): DiscoverySuggestion | null {
	const related = held.filter((card) => sameTask(card.evidence, proposal.evidence));
	if (!related.length) return proposal;
	const handled = new Set(related.flatMap(({ evidence }) => evidence.flatMap(evidenceLinks)));
	const evidence = proposal.evidence.filter(
		({ source, url }) => source === "slack" || !handled.has(url),
	);
	const wholeRequest = related.some((card) => !citesWork(card.evidence));
	return wholeRequest || !citesWork(evidence) ? null : { ...proposal, evidence };
}

/**
 * Drops open suggestions that rely on a source whose access was withdrawn. Held tasks
 * record what the person decided, so they stay, without what was copied from the source.
 */
export function withdraw(
	state: Pick<ActivityState, "cards" | "snoozed">,
	withdrawn: (source: Source) => boolean,
): Card[] {
	const held = new Set(heldCards(state));
	return state.cards.flatMap((card) => {
		if (!card.evidence.some(({ source }) => withdrawn(source))) return [card];
		if (!held.has(card)) return [];
		return {
			...card,
			evidence: card.evidence.map((item) =>
				withdrawn(item.source) ? discoveryEvidence.parse(item) : item,
			),
		};
	});
}

/** What is kept of a deleted suggestion: its links, and nothing copied from the source. */
export function tombstone({ id, action, evidence, score }: Card): Card {
	const now = Date.now();
	return {
		id,
		title: "Deleted task",
		why: "",
		action,
		workspaceId: null,
		score,
		evidence: evidence.map((item) => discoveryEvidence.parse(item)),
		updatedAt: now,
		archivedAt: now,
		deleted: true,
	};
}

/**
 * A failed source keeps its last checkpoint. A completed one archives the tasks it found
 * finished, unless a suggestion carries them on, and drops others it reread and left out.
 */
export function reconcile(
	state: Pick<ActivityState, "cards" | "snoozed">,
	suggestions: DiscoverySuggestion[],
	completed: Source[],
	unchecked: string[] = [],
	finished: DiscoveryFinished[] = [],
): Card[] {
	const held = heldCards(state);
	const remaining = new Set(openCards(state));
	const proposals = suggestions.flatMap((suggestion) => beyond(held, suggestion) ?? []);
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
			const previous = evidence.get(item.url);
			if (previous && lacksPreview(item)) continue;
			if (item.source === "slack" && previous?.source === "slack" && previous.message) {
				const message = item.message ?? previous.message;
				const avatar = message.avatar ?? previous.message.avatar;
				evidence.set(item.url, { ...item, message: avatar ? { ...message, avatar } : message });
				continue;
			}
			evidence.set(item.url, item);
		}
		const chosen = matches.find((card) => card.workspaceChosen);
		// Keep the requested quote first for the task and its session draft, even on a link-only refresh.
		const primary = proposal.evidence
			.map((item) => evidence.get(item.url))
			.find((item) => item?.source === "slack" && item.message);
		if (primary) evidence.delete(primary.url);
		const items = [...evidence.values()].slice(primary ? 1 - MAX_EVIDENCE : -MAX_EVIDENCE);
		if (primary) items.unshift(primary);
		updates.push({
			...proposal,
			...(chosen && { workspaceId: chosen.workspaceId, workspaceChosen: true }),
			...(matches.some(({ kept }) => kept) && { kept: true }),
			// Finding a task again doesn't make it new again.
			...(matches.every(({ unread }) => unread) && { unread: true }),
			id: matches[0]?.id ?? randomUUID(),
			updatedAt: Date.now(),
			evidence: items,
		});
	}
	const reasons = new Map(finished.map(({ id, reason }) => [id, reason]));
	const done = [...remaining].filter(
		(card) => reasons.has(card.id) && card.evidence.every(({ source }) => checked.has(source)),
	);
	for (const card of done) remaining.delete(card);
	const archived = done.map((card) => ({
		...card,
		archivedAt: Date.now(),
		finished: reasons.get(card.id),
	}));
	const byScore = (a: Card, b: Card) => b.score - a.score;
	const unconfirmed = [...remaining]
		.filter((card) =>
			card.evidence.some((item) => !checked.has(item.source) || unread.has(item.url)),
		)
		.sort(byScore);
	// What this check found comes first: a task nobody rechecked only fills a free place.
	const open = [...updates, ...unconfirmed];
	const places = open.filter(({ kept }) => !kept).slice(0, MAX_CARDS);
	return [...open.filter(({ kept }) => kept), ...places].sort(byScore).concat(archived, held);
}
