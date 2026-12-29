/**
 * Evaluates a shell command against a `bash` permission map the way Kilo does:
 * the last matching rule wins and no match asks. Matching is a local copy of
 * kilocode `packages/core/src/util/wildcard.ts` — `*` spans anything, a trailing
 * ` *` is optional, `\` is normalized to `/`, and `ignoreCase` stands in for
 * win32, where Kilo matches case-insensitively.
 */
export function evaluateShell(
	rules: Readonly<Record<string, string>>,
	command: string,
	options: { ignoreCase?: boolean } = {},
): string {
	const matched = Object.keys(rules).findLast((pattern) =>
		matchWildcard(command, pattern, options.ignoreCase ?? false),
	);
	return matched === undefined ? "ask" : rules[matched]!;
}

function matchWildcard(input: string, pattern: string, ignoreCase: boolean): boolean {
	const normalized = input.replaceAll("\\", "/");
	let escaped = pattern
		.replaceAll("\\", "/")
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, ".");
	if (escaped.endsWith(" .*")) escaped = `${escaped.slice(0, -3)}( .*)?`;
	return new RegExp(`^${escaped}$`, ignoreCase ? "si" : "s").test(normalized);
}
