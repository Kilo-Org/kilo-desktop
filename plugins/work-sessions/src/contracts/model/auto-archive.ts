import { z } from "zod";

import {
	defineDomainObject,
	defineExtensionPoint,
	implementation,
	method,
} from "@kilo-desktop/kernel";

import type { WorkSession } from "./work-sessions";

/** The built-in rule that archives work sessions nobody has touched for `inactiveDays`. */
export const INACTIVE_AUTO_ARCHIVE_RULE = "kilo.work-sessions/inactive";

export const DEFAULT_INACTIVE_DAYS = 7;
export const MIN_INACTIVE_DAYS = 1;
export const MAX_INACTIVE_DAYS = 365;

export const inactiveDaysSchema = z.number().int().min(MIN_INACTIVE_DAYS).max(MAX_INACTIVE_DAYS);

export const autoArchiveStateSchema = z.object({
	/** Rules the person turned on or off, by contribution key; others use their `defaultEnabled`. */
	rules: z.record(z.string(), z.boolean()),
	inactiveDays: inactiveDaysSchema,
});
export type AutoArchiveState = z.output<typeof autoArchiveStateSchema>;

/**
 * Settings → Sessions: which `auto-archive-rule` contributions apply and how
 * many idle days the built-in inactivity rule waits. The `auto-archive`
 * service reads them in main.
 */
export const AutoArchive = defineDomainObject({
	id: "kilo.work-sessions/auto-archive",
	home: "main",
	description: "Which automatic archive rules apply, and after how many idle days.",
	state: autoArchiveStateSchema,
	methods: {
		/** Merges `rules` over the saved choices and replaces `inactiveDays` when given. */
		update: method(
			z.object({
				rules: z.record(z.string(), z.boolean()).optional(),
				inactiveDays: inactiveDaysSchema.optional(),
			}),
			autoArchiveStateSchema,
		),
	},
});

export const autoArchiveRuleMetadataSchema = z.object({
	title: z.string(),
	description: z.string().optional(),
	/** False: the rule always applies and Settings shows it as a note, without a toggle. */
	configurable: z.boolean().default(true),
	/** Whether a configurable rule applies before the person chooses. */
	defaultEnabled: z.boolean().default(false),
	/**
	 * Another rule's contribution key: this rule applies only while that one
	 * does, and Settings indents its toggle under it.
	 */
	parent: z.string().optional(),
});
export type AutoArchiveRuleMetadata = z.output<typeof autoArchiveRuleMetadataSchema>;

/**
 * A rule's answer for one work session. `archive` carries a `reason` (e.g.
 * the pull request and its state) for the log. Any `keep` outweighs every
 * `archive`; null abstains.
 */
export type AutoArchiveVerdict =
	| { readonly verdict: "archive"; readonly reason: string }
	| { readonly verdict: "keep" }
	| null;

export interface AutoArchiveRuleInput {
	readonly workSession: WorkSession;
	readonly now: number;
	/**
	 * When the person last worked in the work session (ms): the last turn
	 * they started in one of its chats, else when it was created. Outcomes
	 * that happened before it (a pull request merged earlier) don't archive.
	 */
	readonly userActivityAt: number;
}

export interface AutoArchiveRuleImplementation {
	evaluate(input: AutoArchiveRuleInput): AutoArchiveVerdict;
	/** Called whenever the rule's answers may have changed, so work sessions are checked again now. */
	subscribe?(listener: () => void): () => void;
}

/**
 * When a work session is archived automatically. The `auto-archive` service
 * asks every applicable rule about every live, unpinned, idle work session
 * the person hasn't restored since its last turn, and archives (locally,
 * undoably) on an `archive` no rule answered `keep` to.
 */
export const AutoArchiveRule = defineExtensionPoint({
	id: "kilo.work-sessions/auto-archive-rule",
	kind: "additive",
	description: "When a work session is archived automatically, or kept from it.",
	metadata: autoArchiveRuleMetadataSchema,
	implementation: implementation<AutoArchiveRuleImplementation>("main"),
});

/** Whether a rule applies under `state`: always when not configurable, else the person's choice or its default; and its parent too. */
export function isAutoArchiveRuleEnabled(
	rules: readonly { readonly key: string; readonly metadata: AutoArchiveRuleMetadata }[],
	key: string,
	state: AutoArchiveState,
	seen: ReadonlySet<string> = new Set(),
): boolean {
	const rule = rules.find((candidate) => candidate.key === key);
	if (!rule || seen.has(key)) return false;
	const own = rule.metadata.configurable
		? (state.rules[key] ?? rule.metadata.defaultEnabled)
		: true;
	if (!own) return false;
	const parent = rule.metadata.parent;
	return (
		parent === undefined || isAutoArchiveRuleEnabled(rules, parent, state, new Set([...seen, key]))
	);
}
