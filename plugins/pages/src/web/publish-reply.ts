import {
	normalizeMcpEndpointUrl,
	type MessageActionDestination,
	type MessageActionMcp,
	type MessageActionProps,
} from "@kilo-desktop/plugin-chat/contracts";

import { parseResultJson } from "./page-call";

const MAX_TITLE_LENGTH = 59;

// Keep only fingerprints of unresolved attempts, never chat text. A confirmed
// publication or definite non-retryable refusal ends the attempt; publishing
// again intentionally creates a new Page.
const attempts = new Map<string, string>();

export type PublishReplyErrorKind =
	| "unsupported_markdown"
	| "auth"
	| "quota"
	| "too_large"
	| "rate_limited"
	| "nonce_conflict"
	| "unknown";

export class PublishReplyError extends Error {
	readonly kind: PublishReplyErrorKind;

	constructor(kind: PublishReplyErrorKind, message = "Pages declined the request.") {
		super(message);
		this.name = "PublishReplyError";
		this.kind = kind;
	}
}

const AUTH_ERROR_CODES = new Set([
	"auth_required",
	"api_keys_unsupported",
	"invalid_kilo_token",
	"oauth_invalid_token",
	"oauth_insufficient_scope",
	"unauthenticated",
	"access_denied",
	"account_unavailable",
]);

const RETRYABLE_ERROR_CODES = new Set([
	"outcome_unknown",
	"operation_pending",
	"operation_receipt_capacity",
	"pending_operation_capacity",
	"page_transient_failure",
	"server_error",
	"request_timeout",
	"sign_in_unavailable",
	"page_busy",
]);

function stripControlChars(value: string): string {
	return Array.from(value, (char) => {
		const code = char.codePointAt(0) ?? 0;
		return code <= 0x1f || code === 0x7f ? "" : char;
	}).join("");
}

function clampCodeUnits(value: string, maxUnits: number): string {
	let result = "";
	for (const char of value) {
		if (result.length + char.length > maxUnits) break;
		result += char;
	}
	return result;
}

function isSafePagePath(pathname: string): boolean {
	if (!/^\/p\/[A-Za-z0-9._-]+(?:\/[^/]+)*$/.test(pathname)) return false;
	return !pathname.split("/").some((segment) => {
		if (!segment) return false;
		try {
			const decoded = decodeURIComponent(segment);
			return (
				decoded === "." ||
				decoded === ".." ||
				decoded.includes("/") ||
				decoded.includes("\\") ||
				stripControlChars(decoded) !== decoded
			);
		} catch {
			return true;
		}
	});
}

function classifyErrorCode(code: unknown): PublishReplyErrorKind {
	if (typeof code !== "string") return "unknown";
	if (code === "unsupported_markdown") return "unsupported_markdown";
	if (AUTH_ERROR_CODES.has(code)) return "auth";
	if (code === "page_quota_exceeded") return "quota";
	if (code === "request_too_large") return "too_large";
	if (code === "rate_limited") return "rate_limited";
	if (code === "nonce_conflict" || code === "invalid_nonce") return "nonce_conflict";
	return "unknown";
}

function normalizeHeadingTitle(raw: string): string {
	const cleaned = stripControlChars(raw.slice(0, 200))
		.replace(/\*\*|`/g, "")
		.trim();
	return clampCodeUnits(cleaned, MAX_TITLE_LENGTH).trim();
}

export function suggestedTitle(markdown: string) {
	const firstLine = (markdown.trimStart().split(/\r?\n/, 1)[0] ?? "").slice(0, 200);
	const stripped = firstLine.replace(/^(?:#{1,6}\s+|>\s*)/, "").replace(/[ \t]+#+[ \t]*$/, "");
	return normalizeHeadingTitle(stripped) || "Kilo reply";
}

export async function publishReply(
	call: MessageActionMcp["call"],
	destination: MessageActionDestination,
	reply: Pick<MessageActionProps, "messageId" | "markdown">,
	title: string,
) {
	const trimmedTitle = stripControlChars(title).trim();
	const normalizedEndpoint = normalizeMcpEndpointUrl(destination.url);
	if (!trimmedTitle || trimmedTitle.length > MAX_TITLE_LENGTH || !normalizedEndpoint) {
		throw new PublishReplyError("unknown", "Invalid publication parameters.");
	}
	const destinationOrigin = new URL(normalizedEndpoint).origin;

	// Pages renders the title itself. Strip a matching ATX H1 (0-3 spaces, not an
	// indented code block), keeping the heading if the person renamed the Page.
	const markdown = reply.markdown.replace(
		/^(?:[ \t]*\r?\n)* {0,3}# +([^\r\n]+?)(?:[ \t]+#+)?[ \t]*(?:\r?\n(?:[ \t]*\r?\n)*|$)/,
		(match, heading: string) => (normalizeHeadingTitle(heading) === trimmedTitle ? "" : match),
	);
	// Reopening the dialog after a lost response must replay the same receipt, not publish twice.
	const key = JSON.stringify([
		reply.messageId,
		destination.id,
		normalizedEndpoint,
		trimmedTitle,
		markdown,
	]);
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
	const fingerprint = btoa(String.fromCharCode(...new Uint8Array(hash)));
	const nonce = attempts.get(fingerprint) ?? crypto.randomUUID();
	attempts.set(fingerprint, nonce);
	if (attempts.size > 100) attempts.delete(attempts.keys().next().value!);

	const result = await call(destination, "create_page", { title: trimmedTitle, markdown, nonce });
	const receipt = parseResultJson(result);
	if (!result || typeof result !== "object" || ("isError" in result && result.isError)) {
		const code = typeof receipt?.code === "string" ? receipt.code : undefined;
		const retryable =
			receipt?.retryable === true || (code !== undefined && RETRYABLE_ERROR_CODES.has(code));
		if (code && !retryable) attempts.delete(fingerprint);
		throw new PublishReplyError(classifyErrorCode(code));
	}
	const url = typeof receipt?.url === "string" ? URL.parse(receipt.url) : null;
	if (
		!url ||
		url.origin !== destinationOrigin ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		!isSafePagePath(url.pathname) ||
		receipt?.applied === false ||
		receipt?.superseded === true
	) {
		throw new PublishReplyError("unknown", "No valid Page link was returned.");
	}
	attempts.delete(fingerprint);
	return url.href;
}
