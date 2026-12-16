export const REDACTED = "[REDACTED]";

/** Matches pure `{env:VAR}` or `Bearer/Basic {env:VAR}` placeholders that carry no raw secret. */
const ENV_PLACEHOLDER_PATTERN = /^(?:(?:Bearer|Basic)\s+)?\{env:[A-Za-z_][A-Za-z0-9_]*\}$/;

/**
 * Key segments that identify secret fields (API keys, tokens, passwords,
 * credentials, and auth headers). Non-secret numeric limits like `maxTokens`
 * or `tokenLimit` are excluded via value type and explicit non-secret suffixes.
 */
const SECRET_KEY_PATTERN =
	/(?:^|[_-])(?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|id[_-]?token|session[_-]?token|secret|client[_-]?secret|password|passwd|passphrase|pwd|authorization|proxy[_-]?authorization|cookie|set[_-]?cookie|private[_-]?key|credential|credentials|connection[_-]?string|x[_-]?api[_-]?key|x[_-]?auth[_-]?token|x[_-]?access[_-]?token)(?:$|[_-])/i;

const NON_SECRET_TOKEN_KEY_PATTERN =
	/(?:^|[_-])(?:max[_-]?tokens?|token[_-]?(?:limit|count|budget|window)|context[_-]?tokens?)$/i;

/** Recognizes credential-shaped string values regardless of key name. */
const SECRET_VALUE_PATTERN =
	/^(?:Bearer\s+\S+|Basic\s+\S+|sk-[A-Za-z0-9_-]{12,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abps]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})$/;

/** Redacts embedded `user:pass@` credentials in URLs. */
const URL_CREDENTIALS_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@:]+:[^/\s@]+)@/g;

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

function redactString(value: string, secretKey: boolean): string {
	if (isEnvPlaceholder(value)) return value;
	if (secretKey) return REDACTED;
	const trimmed = value.trim();
	if (SECRET_VALUE_PATTERN.test(trimmed)) return REDACTED;
	if (URL_CREDENTIALS_PATTERN.test(value)) {
		URL_CREDENTIALS_PATTERN.lastIndex = 0;
		return value.replace(URL_CREDENTIALS_PATTERN, `$1${REDACTED}@`);
	}
	return value;
}

/**
 * Recursively clones and redacts secrets from a parsed Kilo config value
 * before it crosses IPC to a renderer plugin. Pure `{env:VAR}` placeholders
 * remain readable so Desktop's managed entries stay inspectable.
 */
export function redactConfigValue(value: unknown, parentKey?: string): unknown {
	const secretKey = parentKey !== undefined && isSecretKey(parentKey);
	if (typeof value === "string") {
		return redactString(value, secretKey);
	}
	if (value === null || typeof value !== "object") {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => redactConfigValue(item, secretKey ? parentKey : undefined));
	}
	const result: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		result[key] = redactConfigValue(entry, key);
	}
	return result;
}

export function redactConfigObject(
	record: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	return redactConfigValue(record) as Record<string, unknown>;
}
