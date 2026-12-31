import { WEBMCP_ENDPOINT_TOKEN_ENV, WEBMCP_ENDPOINT_URL_ENV } from "./agent/webmcp-relay-config";

/**
 * Reserved env keys contributors cannot override, compared case-insensitively
 * because Windows treats env var names that way at the CreateProcess/libuv
 * layer and macOS/Linux can ship upper- and lower-case variants together.
 *
 * - **Exact:** process-search hijacks (`PATH`), proxy bypasses (`NO_PROXY`),
 *   Node runtime hooks (`NODE_OPTIONS`) and Electron-as-Node
 *   (`ELECTRON_RUN_AS_NODE`).
 * - **Prefix:** whole namespaces reserved to Kilo (`KILO_`) and the XDG spec
 *   (`XDG_`), plus the macOS dynamic linker family (`DYLD_`) and Linux
 *   loader-preload family (`LD_`). Reserving prefixes prevents a contributor
 *   from shipping a future variant we have not enumerated.
 */
const RESERVED_EXACT_UPPER = new Set(["PATH", "NO_PROXY", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"]);

const RESERVED_PREFIXES_UPPER = ["KILO_", "XDG_", "DYLD_", "LD_"] as const;

/**
 * Keys contributors may not override in the Kilo server's environment.
 * Compared case-insensitively because Windows treats variables that way and
 * macOS/Linux can carry upper- and lower-case variants together.
 */
export function isReservedEnvKey(key: string): boolean {
	const upper = key.toUpperCase();
	if (RESERVED_EXACT_UPPER.has(upper)) return true;
	return RESERVED_PREFIXES_UPPER.some((prefix) => upper.startsWith(prefix));
}

/** Splits contributed env into usable variables and reserved keys that were ignored. */
export function sanitizeContributedEnv(contributed: Readonly<Record<string, string>>): {
	env: Record<string, string>;
	ignored: string[];
} {
	const env: Record<string, string> = {};
	const ignored: string[] = [];
	for (const [key, value] of Object.entries(contributed)) {
		if (isReservedEnvKey(key)) {
			ignored.push(key);
			continue;
		}
		env[key] = value;
	}
	return { env, ignored };
}

const SCRUBBED_INHERITED_UPPER = new Set([
	"KILO_TELEMETRY_LEVEL",
	"KILO_MACHINE_ID",
	"KILO_CONFIG_CONTENT",
	"KILO_CONFIG_DIR",
	"XDG_CONFIG_HOME",
	"NODE_OPTIONS",
	"ELECTRON_RUN_AS_NODE",
	"KILO_CLI_TOKEN_ISSUER",
	"KILO_API_KEY",
	WEBMCP_ENDPOINT_URL_ENV.toUpperCase(),
	WEBMCP_ENDPOINT_TOKEN_ENV.toUpperCase(),
]);

/**
 * Inherited variables the Kilo server never receives (Desktop injects its own
 * values for the managed ones, or scrubs them for security). Mirrors the
 * deletion rules in `KiloServerManager.#createEnvironment`.
 */
export function scrubInheritedServerEnv(
	environment: NodeJS.ProcessEnv,
	platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
	const scrubbed: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(environment)) {
		const upper = name.toUpperCase();
		if (SCRUBBED_INHERITED_UPPER.has(upper)) continue;
		if (platform === "linux" && upper === "LD_PRELOAD") continue;
		if (platform === "darwin" && upper.startsWith("DYLD_")) continue;
		scrubbed[name] = value;
	}
	return scrubbed;
}
