import { execa } from "execa";
import { z } from "zod";

const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** How the GitHub CLI exits when no account is signed in. */
const SIGN_IN_REQUIRED = 4;

type Failure = "missing" | "signed-out" | "failed";

/** Carries no output from the CLI, which could name private repositories. */
export class GithubCliError extends Error {
	constructor(readonly reason: Failure) {
		super(`GitHub CLI: ${reason}`);
	}
}

const responseSchema = z.object({
	data: z.record(z.string(), z.unknown()).nullish(),
	errors: z.array(z.object({ type: z.string().optional(), message: z.string() })).default([]),
});
export interface GithubResponse {
	readonly data: Record<string, unknown>;
	/** GitHub can answer in part, for example without an organization that requires SSO. */
	readonly errors: readonly { type?: string | undefined; message: string }[];
}
export type GithubQuery = (
	query: string,
	variables: Record<string, string | number | undefined>,
	signal: AbortSignal,
) => Promise<GithubResponse>;

function parse(stdout: string) {
	try {
		return responseSchema.safeParse(JSON.parse(stdout)).data;
	} catch {
		return undefined;
	}
}

/**
 * Runs GraphQL through the person's GitHub CLI, so Kilo never holds their token.
 * That token can usually write, so callers own every query's text and pass
 * anything the agent chose as variables. Those go in a JSON body on stdin: the
 * CLI's own `-F` fields would read a local file for a value starting with `@`.
 */
export function createGithubQuery(environmentReady: () => Promise<void>): GithubQuery {
	return async (query, variables, signal) => {
		await environmentReady();
		signal.throwIfAborted();
		const result = await execa(
			"gh",
			["api", "graphql", "--hostname", "github.com", "--input", "-"],
			{
				input: JSON.stringify({ query, variables }),
				reject: false,
				timeout: TIMEOUT_MS,
				maxBuffer: MAX_RESPONSE_BYTES,
				cancelSignal: signal,
				windowsHide: true,
				env: { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
			},
		);
		signal.throwIfAborted();
		if (result.code === "ENOENT") throw new GithubCliError("missing");
		if (result.exitCode === SIGN_IN_REQUIRED || /HTTP 401|Bad credentials/i.test(result.stderr))
			throw new GithubCliError("signed-out");
		// A partial answer also exits nonzero, with what it could read on stdout.
		const response = parse(result.stdout);
		if (!response?.data) throw new GithubCliError("failed");
		return { data: response.data, errors: response.errors };
	};
}
