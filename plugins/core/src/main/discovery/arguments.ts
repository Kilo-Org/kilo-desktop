import type { z } from "zod";

interface Problem {
	readonly argument: string;
	readonly rule: string;
}

/**
 * An operation the agent called in a way it doesn't allow, so nothing was sent. The message says
 * which arguments and what they must be, for the agent to correct and for the log. It never holds
 * their values, which can be private text.
 */
export class InvalidArguments extends Error {
	constructor(problems: readonly Problem[]) {
		const details = problems.map(({ argument, rule }) => `${argument}: ${rule}`).join("; ");
		super(`Invalid discovery arguments. ${details}`);
	}
}

function problemsOf(issue: z.core.$ZodIssue): Problem[] {
	const path = issue.path.join(".");
	if (issue.code !== "unrecognized_keys")
		return [{ argument: path || "arguments", rule: issue.message }];
	// The agent makes these names up, so one that isn't a plain name could hold anything.
	return issue.keys.map((key) => ({
		argument: [path, /^\w{1,40}$/.test(key) ? key : "(unnamed)"].filter(Boolean).join("."),
		rule: "not an argument of this operation",
	}));
}

/** Validates what the agent passed. A blank argument counts as one it left out. */
export function parseArguments<T>(schema: z.ZodType<T>, args: Record<string, unknown>): T {
	const given = Object.fromEntries(
		Object.entries(args).filter(([, value]) => value !== null && value !== ""),
	);
	const parsed = schema.safeParse(given);
	if (!parsed.success) throw new InvalidArguments(parsed.error.issues.flatMap(problemsOf));
	return parsed.data;
}
