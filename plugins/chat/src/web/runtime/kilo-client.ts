import { OpenCode, type OpenCodeClient } from "@kilocode/client";

import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

/** Identifies a running server: a restart may change its address or password. */
export const connectionKey = (connection: ServerConnection) =>
	`${connection.baseUrl}\n${connection.username}\n${connection.password}`;

/** Reads in flight at once: Chromium opens at most six connections per origin. */
export const MAX_READS_IN_FLIGHT = 4;

/**
 * `fetch` with at most `limit` reads (GET requests) in flight at once, the
 * rest waiting their turn in order. The event stream (`/api/event`) and
 * writes are never held: a held write could wait behind reads, and a
 * `/command` stays open while it runs. Bounding the reads keeps a burst of
 * history reads (a reconnect resyncing every session) from taking every
 * connection Chromium allows the server's origin, which would stall the
 * event stream's reconnect.
 */
export function limitReads(
	fetch: typeof globalThis.fetch,
	limit = MAX_READS_IN_FLIGHT,
): typeof globalThis.fetch {
	let inFlight = 0;
	const waiting: (() => void)[] = [];
	const release = () => {
		inFlight -= 1;
		waiting.shift()?.();
	};
	return async (input, init) => {
		const request = input instanceof Request ? input : undefined;
		const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
		const url = request?.url ?? String(input);
		if (method !== "GET" || new URL(url, "http://localhost").pathname === "/api/event") {
			return fetch(input, init);
		}
		if (inFlight >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
		inFlight += 1;
		try {
			return await fetch(input, init);
		} finally {
			release();
		}
	};
}

/** A Kilo v2 client for the running server, authenticated with its per-launch credentials. */
export function createKiloClient(connection: ServerConnection): OpenCodeClient {
	const credentials = globalThis.btoa(`${connection.username}:${connection.password}`);
	return OpenCode.make({
		baseUrl: connection.baseUrl,
		headers: { authorization: `Basic ${credentials}` },
		// Looked up per request, so a fetch installed later (a test's fake server) is used.
		fetch: limitReads((input, init) => globalThis.fetch(input, init)),
	});
}

/**
 * The window's Kilo client, one per server connection. v2 calls name their
 * session (the server resolves its location) or take a `location`, so no
 * client is kept per directory.
 */
export class KiloClients {
	#key: string | undefined;
	#client: OpenCodeClient | undefined;

	for(connection: ServerConnection): OpenCodeClient {
		const key = connectionKey(connection);
		if (key !== this.#key || !this.#client) {
			this.#key = key;
			this.#client = createKiloClient(connection);
		}
		return this.#client;
	}
}

const shared = new KiloClients();

/** The window's client for the given server. */
export function kiloClient(connection: ServerConnection): OpenCodeClient {
	return shared.for(connection);
}
