import type { QueryClient } from "@tanstack/react-query";

import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import { readFolderRules, type FolderRules, type RulesReader } from "./workspace-rules";

/**
 * The window's cache of a folder's instruction files (`config.rules`), shared
 * by the composer's Instructions popover and the system prompt each turn
 * sends: the popover's refetch and Create refresh what prompts read, and a
 * prompt reads the server only when the cache is cold or older than
 * `PROMPT_RULES_STALE_MS`.
 */
export const rulesQueryKey = (connection: ServerConnection | undefined, directory: string) => [
	"kilo.chat",
	"config.rules",
	connection?.baseUrl,
	connection?.version,
	directory,
];

/** How old cached rules a prompt still uses, so edits made outside the app reach the agent. */
const PROMPT_RULES_STALE_MS = 30_000;
/** How long a prompt waits on a cold folder before sending without its rules. */
const PROMPT_RULES_TIMEOUT_MS = 2_000;

/** The query function: null for a server without `config.rules`. */
export const fetchRules = (connection: ServerConnection, directory: string) =>
	readFolderRules(connection, directory).then((rules) => rules ?? null);

/**
 * A `RulesReader` for prompts over the shared cache. A read slower than
 * `timeoutMs` answers undefined so the turn isn't held, while the read goes
 * on to fill the cache for the next turn.
 */
export function cachedRulesReader(
	queries: QueryClient,
	connection: ServerConnection,
	timeoutMs = PROMPT_RULES_TIMEOUT_MS,
): RulesReader {
	return (directory) => {
		const read = queries
			.fetchQuery({
				queryKey: rulesQueryKey(connection, directory),
				queryFn: () => fetchRules(connection, directory),
				staleTime: PROMPT_RULES_STALE_MS,
			})
			.then((rules): FolderRules | undefined => rules ?? undefined);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<undefined>((resolve) => {
			timer = setTimeout(() => resolve(undefined), timeoutMs);
		});
		return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
	};
}
