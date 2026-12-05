import { z } from "zod";

import {
	defineDomainObject,
	defineExtensionPoint,
	implementation,
	method,
} from "@kilo-desktop/kernel";

import type { WorkSession } from "./work-sessions";

/** Feature flag gating Settings → Cleanup and automatic session/worktree cleanup. */
export const SESSION_CLEANUP_FLAG = "session-cleanup";

/** The built-in rule that cleans up work sessions nobody has touched for `inactiveDays`. */
export const INACTIVE_AUTO_ARCHIVE_RULE = "kilo.work-sessions/inactive";

export const DEFAULT_INACTIVE_DAYS = 7;
export const MIN_INACTIVE_DAYS = 1;
export const MAX_INACTIVE_DAYS = 365;

export const inactiveDaysSchema = z.number().int().min(MIN_INACTIVE_DAYS).max(MAX_INACTIVE_DAYS);

export const autoArchiveActionSchema = z.enum(["off", "archive", "delete"]);
export type AutoArchiveAction = z.output<typeof autoArchiveActionSchema>;

export const autoArchiveStateSchema = z.object({
	/** Boolean rule choices (child keep-rules and legacy on/off entries), by contribution key. */
	rules: z.record(z.string(), z.boolean()),
	/** Per-rule cleanup action (`off`, `archive`, `delete`), by contribution key. */
	actions: z.record(z.string(), autoArchiveActionSchema),
	inactiveDays: inactiveDaysSchema,
});
export type AutoArchiveState = z.output<typeof autoArchiveStateSchema>;

export const autoArchiveUpdatePatchSchema = z.object({
	rules: z.record(z.string(), z.boolean()).optional(),
	actions: z.record(z.string(), autoArchiveActionSchema).optional(),
	inactiveDays: inactiveDaysSchema.optional(),
});
export type AutoArchiveUpdatePatch = z.output<typeof autoArchiveUpdatePatchSchema>;

export const autoArchivePreviewSchema = z.object({
	/** Eligible sessions that match a `delete` rule under the proposed settings. */
	deleteCount: z.number().int().min(0),
	/** Eligible sessions that match an `archive` rule under the proposed settings. */
	archiveCount: z.number().int().min(0),
});
export type AutoArchivePreview = z.output<typeof autoArchivePreviewSchema>;

/**
 * Settings → Cleanup → Sessions: which `auto-archive-rule` contributions apply,
 * whether each trigger archives or deletes, and how many idle days the built-in
 * inactivity rule waits. The `auto-archive` service reads them in main.
 */
export const AutoArchive = defineDomainObject({
	id: "kilo.work-sessions/auto-archive",
	home: "main",
	description:
		"Which automatic session cleanup rules apply, whether they archive or delete, and after how many idle days.",
	state: autoArchiveStateSchema,
	methods: {
		/** Merges `rules`/`actions` over the saved choices and replaces `inactiveDays` when given. */
		update: method(autoArchiveUpdatePatchSchema, autoArchiveStateSchema),
		/** Counts eligible sessions matching archive or delete under a proposed settings patch without saving. */
		preview: method(autoArchiveUpdatePatchSchema, autoArchivePreviewSchema),
	},
});

export const autoArchiveRuleMetadataSchema = z.object({
	title: z.string(),
	description: z.string().optional(),
	/** False: the rule always applies and Settings shows no control for it. */
	configurable: z.boolean().default(true),
	/** Whether a configurable rule defaults to active (`archive` for triggers, on for child rules). */
	defaultEnabled: z.boolean().default(false),
	/**
	 * Another rule's contribution key: this rule applies only while that one
	 * does, and Settings nests its toggle under it.
	 */
	parent: z.string().optional(),
});
export type AutoArchiveRuleMetadata = z.output<typeof autoArchiveRuleMetadataSchema>;

/**
 * A rule's answer for one work session. `archive` signals that the trigger
 * matched (carrying a `reason` for the log; the service applies the rule's
 * configured action — archive or delete). Any `keep` outweighs every match;
 * null abstains.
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
	 * that happened before it (a pull request merged earlier) don't trigger.
	 */
	readonly userActivityAt: number;
}

export interface AutoArchiveRuleImplementation {
	evaluate(input: AutoArchiveRuleInput): AutoArchiveVerdict;
	/** Called whenever the rule's answers may have changed, so work sessions are checked again now. */
	subscribe?(listener: () => void): () => void;
}

/**
 * When a work session is cleaned up automatically (archived or deleted), or
 * kept from it. The `auto-archive` service asks every applicable rule about
 * every live, unpinned, idle work session the person hasn't restored since its
 * last turn.
 */
export const AutoArchiveRule = defineExtensionPoint({
	id: "kilo.work-sessions/auto-archive-rule",
	kind: "additive",
	description: "When a work session is cleaned up automatically, or kept from it.",
	metadata: autoArchiveRuleMetadataSchema,
	implementation: implementation<AutoArchiveRuleImplementation>("main"),
});

/**
 * Effective action for a rule under `state`: always `"archive"` when not
 * configurable, else `state.actions[key]`, legacy `state.rules[key]`, or
 * `defaultEnabled`; `"off"` whenever its parent is `"off"`.
 */
export function autoArchiveRuleAction(
	rules: readonly { readonly key: string; readonly metadata: AutoArchiveRuleMetadata }[],
	key: string,
	state: AutoArchiveState,
	seen: ReadonlySet<string> = new Set(),
): AutoArchiveAction {
	const rule = rules.find((candidate) => candidate.key === key);
	if (!rule || seen.has(key)) return "off";
	const own: AutoArchiveAction = !rule.metadata.configurable
		? "archive"
		: (state.actions?.[key] ??
			(key in state.rules
				? state.rules[key]
					? "archive"
					: "off"
				: rule.metadata.defaultEnabled
					? "archive"
					: "off"));
	if (own === "off") return "off";
	const parent = rule.metadata.parent;
	if (parent === undefined) return own;
	return autoArchiveRuleAction(rules, parent, state, new Set([...seen, key])) !== "off"
		? own
		: "off";
}

/** Whether a rule applies under `state` (its effective action is not `"off"`). */
export function isAutoArchiveRuleEnabled(
	rules: readonly { readonly key: string; readonly metadata: AutoArchiveRuleMetadata }[],
	key: string,
	state: AutoArchiveState,
	seen: ReadonlySet<string> = new Set(),
): boolean {
	return autoArchiveRuleAction(rules, key, state, seen) !== "off";
}
