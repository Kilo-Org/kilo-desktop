import {
	isAutoArchiveRuleEnabled,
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

/**
 * The reason to archive the work session now, or null: the first applicable
 * rule's `archive`, unless any applicable rule says `keep`. A rule that
 * throws abstains, so one broken contribution can neither archive nor block
 * everything.
 */
export function decideAutoArchive(
	rules: readonly AutoArchiveRuleEntry[],
	state: AutoArchiveState,
	input: AutoArchiveRuleInput,
	onError: (key: string, error: unknown) => void = () => {},
): string | null {
	let reason: string | null = null;
	for (const rule of rules) {
		if (!isAutoArchiveRuleEnabled(rules, rule.key, state)) continue;
		let answer;
		try {
			answer = rule.implementation.evaluate(input);
		} catch (error) {
			onError(rule.key, error);
			continue;
		}
		if (answer?.verdict === "keep") return null;
		if (answer?.verdict === "archive") reason ??= answer.reason;
	}
	return reason;
}
