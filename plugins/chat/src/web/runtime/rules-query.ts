import type { QueryClient } from "@tanstack/react-query";

import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import { readFolderRules, type FolderRules, type RulesReader } from "./workspace-rules";

/*
 * The window's cache of a folder's instruction files (`config.rules`), shared
 * by the composer's Instructions popover and the system prompt each turn
 * sends: the popover's refetch and Create refresh what prompts read.
 *
 * A turn never waits on a folder the cache can answer: cached rules are used
 * as they are and refreshed in the background once older than
 * `staleMs`, so the instructions don't drop out of a turn (and the system
 * prompt doesn't change) because a refresh was slow. Only a folder with
 * nothing cached is waited on, for at most `timeoutMs`; the read goes on to
 * fill the cache for the next turn. A folder whose read or refresh failed
 * within `staleMs` isn't read again on every send: its cached rules (if
 * any) are used as they are.
 */

/** The cache key of a folder's rules on one Kilo server. */
export const rulesQueryKey = (connection: ServerConnection | undefined, directory: string) => [
	"kilo.chat",
	"config.rules",
	connection?.baseUrl,
	connection?.version,
	directory,
];

export interface RulesReadOptions {
	/** How old cached rules get before a turn refreshes them in the background. */
	readonly staleMs?: number;
	/** How long a turn waits on a folder with nothing cached. */
	readonly timeoutMs?: number;
}

const PROMPT_RULES_STALE_MS = 30_000;
const PROMPT_RULES_TIMEOUT_MS = 2_000;

/** The query function: null for a server without `config.rules`. */
export const fetchRules = (connection: ServerConnection, directory: string) =>
	readFolderRules(connection, directory).then((rules) => rules ?? null);

function withTimeout<T>(read: Promise<T>, timeoutMs: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => resolve(undefined), timeoutMs);
	});
	return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
}

/** A `RulesReader` for prompts over the shared cache (see the module comment). */
export function cachedRulesReader(
	queries: QueryClient,
	connection: ServerConnection,
	{ staleMs = PROMPT_RULES_STALE_MS, timeoutMs = PROMPT_RULES_TIMEOUT_MS }: RulesReadOptions = {},
): RulesReader {
	return async (directory) => {
		const queryKey = rulesQueryKey(connection, directory);
		const options = {
			queryKey,
			queryFn: () => fetchRules(connection, directory),
			staleTime: staleMs,
		};
		const state = queries.getQueryState<FolderRules | null>(queryKey);
		const failedRecently = state?.status === "error" && Date.now() - state.errorUpdatedAt < staleMs;
		if (state?.data !== undefined) {
			// No-op while fresh; a failed refresh keeps the cached rules.
			if (!failedRecently) void queries.prefetchQuery(options);
			return state.data ?? undefined;
		}
		if (failedRecently) return undefined;
		const read = queries.fetchQuery(options).then((rules) => rules ?? undefined);
		return withTimeout(read, timeoutMs);
	};
}
