import type {
	MessageActionDestination,
	MessageActionMcp,
	MessageActionProps,
} from "@kilo-desktop/plugin-chat/contracts";

import { parseResultJson } from "./page-call";

// Keep only fingerprints of unresolved attempts, never chat text. A confirmed
// publication ends the attempt; publishing again intentionally creates a new Page.
const attempts = new Map<string, string>();

export class UnsupportedMarkdown extends Error {}

export function suggestedTitle(markdown: string) {
	const firstLine = markdown.trimStart().split(/\r?\n/, 1)[0] ?? "";
	const title = firstLine
		.replace(/^#{1,6}\s+/, "")
		.replace(/\*\*|`/g, "")
		.trim();
	return Array.from(title).slice(0, 59).join("").trim() || "Kilo reply";
}

export async function publishReply(
	call: MessageActionMcp["call"],
	destination: MessageActionDestination,
	reply: Pick<MessageActionProps, "messageId" | "markdown">,
	title: string,
) {
	// Pages renders the title itself. Keep the original heading if the person renamed the Page.
	const markdown = reply.markdown.replace(
		/^\s*# +([^\r\n]+)\r?\n(?:[ \t]*\r?\n)*/,
		(match, heading: string) => (heading.trim() === title ? "" : match),
	);
	// Reopening the dialog after a lost response must replay the same receipt, not publish twice.
	const key = JSON.stringify([reply.messageId, destination.url, title, markdown]);
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
	const fingerprint = btoa(String.fromCharCode(...new Uint8Array(hash)));
	const nonce = attempts.get(fingerprint) ?? crypto.randomUUID();
	attempts.set(fingerprint, nonce);
	if (attempts.size > 100) attempts.delete(attempts.keys().next().value!);
	const result = await call(destination, "create_page", { title, markdown, nonce });
	const receipt = parseResultJson(result);
	if (!result || typeof result !== "object" || ("isError" in result && result.isError)) {
		if (receipt?.code === "unsupported_markdown") throw new UnsupportedMarkdown();
		throw new Error("Pages declined the request.");
	}
	const url = typeof receipt?.url === "string" ? URL.parse(receipt.url) : null;
	if (
		!url ||
		url.origin !== new URL(destination.url).origin ||
		url.username ||
		url.password ||
		!/^\/p\/[^/]+/.test(url.pathname) ||
		receipt?.applied === false
	) {
		throw new Error("No valid Page link was returned.");
	}
	attempts.delete(fingerprint);
	return url.href;
}
