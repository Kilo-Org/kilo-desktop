export const REDACTED = "[REDACTED]";

/** Matches pure `{env:VAR}` or `Bearer/Basic {env:VAR}` placeholders that carry no raw secret. */
const ENV_PLACEHOLDER_PATTERN = /^(?:(?:Bearer|Basic)\s+)?\{env:[A-Za-z_][A-Za-z0-9_]*\}$/i;
const PERMISSION_ACTIONS = new Set(["allow", "ask", "deny"]);

/**
 * Key segments that identify secret fields (API keys, tokens, passwords,
 * credentials, and auth headers). Non-secret numeric limits like `maxTokens`
 * or `tokenLimit` are excluded via explicit non-secret suffixes.
 */
const SECRET_KEY_PATTERN =
	/(?:^|[_-])(?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|id[_-]?token|session[_-]?token|secret|client[_-]?secret|password|passwd|passphrase|pwd|authorization|proxy[_-]?authorization|cookie|set[_-]?cookie|private[_-]?key|credential|credentials|connection[_-]?string|x[_-]?api[_-]?key|x[_-]?auth[_-]?token|x[_-]?access[_-]?token)(?:$|[_-])/i;

const NON_SECRET_TOKEN_KEY_PATTERN =
	/(?:^|[_-])(?:max[_-]?tokens?|token[_-]?(?:limit|count|budget|window)|context[_-]?tokens?)$/i;

const FULL_AUTH_SCHEME_PATTERN = /^(?:Bearer|Basic)\s+\S+$/i;
const EMBEDDED_AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

const PRIVATE_KEY_PATTERN =
	/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[A-Za-z0-9+/=\s\\]*(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----)?/g;

const WEBHOOK_URL_PATTERNS = [
	/\b(https?:\/\/hooks\.slack\.com\/)[A-Za-z0-9/_-]+/gi,
	/\b(https?:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/)[A-Za-z0-9/_-]+/gi,
];

/** Linear-time URL matcher (bounded scheme length, no nested quantifiers). */
const URL_PATTERN = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>]*/gi;
const CHANNEL_TOKEN_PATTERN = /(\/t\/)[A-Za-z0-9_.-]{8,}/g;
const SENSITIVE_QUERY_PARAM =
	/^(?:key|api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|auth|secret|client[_-]?secret|password|passwd|pwd|sig|signature)$/i;

/** Linear-time credential token matchers aligned with Sentry scrubbing patterns. */
const SECRET_TOKEN_PATTERNS = [
	/\beyJ(?:[A-Za-z0-9_]|-(?!eyJ))+(?:\.[A-Za-z0-9_-]*){2,4}/g,
	/\bsk-[A-Za-z0-9_-]{12,}/g,
	/\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}/g,
	/\bAIza[0-9A-Za-z_-]{20,}/g,
	/\bgsk_[A-Za-z0-9]{20,}/g,
	/\bxai-[A-Za-z0-9]{20,}/g,
	/\bhf_[A-Za-z0-9]{20,}/g,
	/\bpplx-[A-Za-z0-9]{20,}/g,
	/\bcsk-[A-Za-z0-9]{20,}/g,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
	/\bgh[pousr]_[A-Za-z0-9]{20,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bglpat-[A-Za-z0-9_-]{16,}/g,
	/\bnpm_[A-Za-z0-9]{20,}/g,
	/\bpypi-[A-Za-z0-9_-]{20,}/g,
	/\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
];

function normalizeKeyForMatch(key: string): string {
	return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function isSecretKey(key: string): boolean {
	const normalized = normalizeKeyForMatch(key);
	if (NON_SECRET_TOKEN_KEY_PATTERN.test(normalized)) return false;
	return SECRET_KEY_PATTERN.test(normalized);
}

function isEnvPlaceholder(value: string): boolean {
	return ENV_PLACEHOLDER_PATTERN.test(value.trim());
}

function redactUrl(rawUrl: string): string {
	const schemeEnd = rawUrl.indexOf("://");
	if (schemeEnd === -1) return rawUrl;

	let result = rawUrl;
	const authorityStart = schemeEnd + 3;
	let authorityEnd = result.length;
	for (const delimiter of ["/", "?", "#"]) {
		const idx = result.indexOf(delimiter, authorityStart);
		if (idx !== -1 && idx < authorityEnd) authorityEnd = idx;
	}
	const authority = result.slice(authorityStart, authorityEnd);
	const atIdx = authority.lastIndexOf("@");
	if (atIdx !== -1) {
		result =
			result.slice(0, authorityStart) +
			REDACTED +
			authority.slice(atIdx) +
			result.slice(authorityEnd);
	}

	result = result.replace(CHANNEL_TOKEN_PATTERN, `$1${REDACTED}`);

	const queryStart = result.indexOf("?");
	if (queryStart !== -1) {
		const hashIdx = result.indexOf("#", queryStart);
		const queryEnd = hashIdx === -1 ? result.length : hashIdx;
		const query = result.slice(queryStart + 1, queryEnd);
		const redactedParams = query.split("&").map((pair) => {
			const eqIdx = pair.indexOf("=");
			if (eqIdx === -1) return pair;
			const paramName = pair.slice(0, eqIdx);
			const paramValue = pair.slice(eqIdx + 1);
			if (isEnvPlaceholder(paramValue)) return pair;
			if (SENSITIVE_QUERY_PARAM.test(paramName)) {
				return `${paramName}=${REDACTED}`;
			}
			return pair;
		});
		result = result.slice(0, queryStart + 1) + redactedParams.join("&") + result.slice(queryEnd);
	}

	return result;
}

function redactString(value: string, secretKey: boolean, inPermission: boolean): string {
	const trimmed = value.trim();
	if (inPermission && PERMISSION_ACTIONS.has(trimmed)) return value;
	if (isEnvPlaceholder(trimmed)) return value;
	if (secretKey) return REDACTED;
	if (FULL_AUTH_SCHEME_PATTERN.test(trimmed)) return REDACTED;

	let scrubbed = value.replace(PRIVATE_KEY_PATTERN, REDACTED);

	if (scrubbed.includes("://")) {
		for (const pattern of WEBHOOK_URL_PATTERNS) {
			scrubbed = scrubbed.replace(pattern, `$1${REDACTED}`);
		}
		scrubbed = scrubbed.replace(URL_PATTERN, redactUrl);
	}

	scrubbed = scrubbed.replace(EMBEDDED_AUTH_SCHEME_PATTERN, `$1 ${REDACTED}`);

	for (const pattern of SECRET_TOKEN_PATTERNS) {
		scrubbed = scrubbed.replace(pattern, REDACTED);
	}

	return scrubbed;
}

type TraversalContext = "root" | "agent-map" | "agent-entry" | "permission" | "default";

function childContext(context: TraversalContext, key: string): TraversalContext {
	if (context === "permission") return "permission";
	if (context === "root") {
		if (key === "permission") return "permission";
		if (key === "agent") return "agent-map";
		return "default";
	}
	if (context === "agent-map") return "agent-entry";
	if (context === "agent-entry" && key === "permission") return "permission";
	return "default";
}

function redactRecursive(
	value: unknown,
	parentKey: string | undefined,
	inSecret: boolean,
	context: TraversalContext,
): unknown {
	const inPermission = context === "permission";
	const secret = inSecret || (!inPermission && parentKey !== undefined && isSecretKey(parentKey));

	if (typeof value === "string") {
		return redactString(value, secret, inPermission);
	}
	if (value === null || typeof value !== "object") {
		return secret ? REDACTED : value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => redactRecursive(item, undefined, secret, "default"));
	}
	const result: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		result[key] = redactRecursive(entry, key, secret, childContext(context, key));
	}
	return result;
}

/**
 * Recursively clones and redacts secrets from a parsed Kilo config value
 * before it crosses IPC to a renderer plugin. Pure `{env:VAR}` placeholders
 * remain readable so Desktop's managed entries stay inspectable.
 */
export function redactConfigValue(value: unknown, parentKey?: string): unknown {
	const context: TraversalContext = parentKey === undefined ? "root" : "default";
	return redactRecursive(value, parentKey, false, context);
}

export function redactConfigObject(
	record: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	return redactConfigValue(record) as Record<string, unknown>;
}
