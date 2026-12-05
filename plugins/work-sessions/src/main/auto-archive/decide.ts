import {
	autoArchiveRuleAction,
	type AutoArchiveRuleImplementation,
	type AutoArchiveRuleInput,
	type AutoArchiveRuleMetadata,
	type AutoArchiveState,
} from "../../contracts/model";

export interface AutoArchiveRuleEntry {
	readonly key: string;
	readonly metadata: AutoArchiveRuleMetadata;
	readonly implementation: AutoArchiveRuleImplementation;
}

export interface AutoArchiveDecision {
	readonly action: "archive" | "delete";
	readonly reason: string;
}

/**
 * Ask every applicable rule about one work session. Any `keep` outweighs every
 * match; when multiple triggers match, `delete` takes precedence over
 * `archive`. A rule that throws is treated as abstaining (and logged via
 * `onError`) so one broken plugin cannot block the others.
 */
export function decideAutoArchive(
	rules: readonly AutoArchiveRuleEntry[],
	state: AutoArchiveState,
	input: AutoArchiveRuleInput,
	onError?: (key: string, error: unknown) => void,
): AutoArchiveDecision | null {
	let matched: AutoArchiveDecision | null = null;
	for (const rule of rules) {
		const action = autoArchiveRuleAction(rules, rule.key, state);
		if (action === "off") continue;
		let verdict;
		try {
			verdict = rule.implementation.evaluate(input);
		} catch (error) {
			onError?.(rule.key, error);
			continue;
		}
		if (verdict?.verdict === "keep") return null;
		if (verdict?.verdict === "archive") {
			const candidate: AutoArchiveDecision = {
				action,
				reason: `${rule.key} (${verdict.reason})`,
			};
			if (matched === null || (matched.action === "archive" && candidate.action === "delete")) {
				matched = candidate;
			}
		}
	}
	return matched;
}
