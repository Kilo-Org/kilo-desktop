export interface MessageActionDestination {
	readonly id: string;
	readonly url: string;
}

/**
 * Canonicalizes an HTTPS MCP endpoint URL for allowlist matching: requires
 * `https:`, rejects credentials, query strings, and fragments, and trims
 * trailing slashes on non-root paths.
 */
export function normalizeMcpEndpointUrl(raw: string): string | null {
	const parsed = URL.parse(raw);
	if (
		!parsed ||
		parsed.protocol !== "https:" ||
		parsed.username ||
		parsed.password ||
		parsed.search ||
		parsed.hash
	) {
		return null;
	}
	const pathname =
		parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
	return `${parsed.origin}${pathname}`;
}

/** Only the global connections and tools declared by the selected action. */
export interface MessageActionMcp {
	destinations(): Promise<MessageActionDestination[]>;
	call(
		destination: MessageActionDestination,
		name: string,
		args: Record<string, unknown>,
	): Promise<unknown>;
}
