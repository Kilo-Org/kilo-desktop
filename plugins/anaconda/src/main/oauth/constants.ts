// OAuth loopback callback server
//
// The authorization server accepts any loopback port for the registered
// `http://127.0.0.1/auth/oidc` redirect (RFC 8252), so the callback server
// binds an ephemeral port and the authorization URL carries the port it
// actually bound. Pinning a port would make sign-in fail whenever another
// local process already holds it.

export const REDIRECT_URI_HOST = "127.0.0.1";
export const REDIRECT_URI_PATH = "/auth/oidc";

/**
 * Port to request. `0` lets the OS pick a free port, which is what production
 * uses; `KILO_OAUTH_PORT` is an explicit override for debugging.
 */
const overriddenPort = process.env.KILO_OAUTH_PORT
	? Number(process.env.KILO_OAUTH_PORT)
	: undefined;
export const REDIRECT_URI_PORT =
	overriddenPort !== undefined && Number.isInteger(overriddenPort) && overriddenPort >= 0
		? overriddenPort
		: 0;

/** How long to wait for the OAuth callback before giving up. */
export const AUTHORIZE_TIMEOUT_MS = 5 * 60 * 1000;
