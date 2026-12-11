export const LOOPBACK_HOST = "127.0.0.1";

/**
 * Extracts `http://127.0.0.1[:port]` from a loopback proxy base URL.
 * Dependency-free so the bundled Kilo server plugin can share it with main.
 */
export function loopbackOrigin(baseUrl: unknown): string | undefined {
	if (typeof baseUrl !== "string" || !URL.canParse(baseUrl)) return undefined;
	const url = new URL(baseUrl);
	if (url.protocol !== "http:" || url.hostname !== LOOPBACK_HOST) return undefined;
	return url.origin;
}
