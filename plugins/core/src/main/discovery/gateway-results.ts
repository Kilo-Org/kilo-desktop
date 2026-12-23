import type { CallToolResult } from "@modelcontextprotocol/client";
import { z } from "zod";

import { slackChannelAllowed } from "./gateway-tools";

const maxCharacters = 20_000;
const evidenceLink =
	/(?:^|[\s"'(<[])(https:\/\/([a-z0-9-]{1,63}(?:\.enterprise)?\.slack\.com)\/archives\/([CDG][A-Z0-9]{2,31})\/p\d{16}|https:\/\/[a-z0-9-]{1,63}\.atlassian\.net\/browse\/[A-Z][A-Z0-9_]*-[1-9]\d*)(?=$|[\s"'|>)\]?,#]|\.(?:\s|$))/g;
const credentials =
	/^(?:access_?token|refresh_?token|id_?token|authorization|client_?secret|password|api_?key|cookie|_meta)$/i;
const revoked = new Set([
	"invalid_auth",
	"invalid_token",
	"token_revoked",
	"token_expired",
	"account_inactive",
]);

function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function failed(value: unknown) {
	if (typeof value === "string")
		return /^(?:error\b|failed to\b|unauthorized\b|forbidden\b|invalid_auth\b|missing_scope\b)/i.test(
			value,
		);
	if (!record(value)) return !Array.isArray(value);
	return (
		value.ok === false ||
		value.success === false ||
		value.isError === true ||
		value.error ||
		(Array.isArray(value.errorMessages) && value.errorMessages.length > 0) ||
		(record(value.errors) && Object.keys(value.errors).length > 0)
	);
}

export function readText(result: CallToolResult, token: string) {
	const values = result.content.flatMap((block) =>
		block.type === "text" && block.text.trim() ? [parse(block.text.trim())] : [],
	);
	if (result.structuredContent) values.push(result.structuredContent);
	if (
		values.some(
			(value) =>
				record(value) &&
				(result.isError || value.ok === false) &&
				typeof value.error === "string" &&
				revoked.has(value.error),
		)
	)
		return null;
	if (result.isError || !values.length || values.some(failed))
		throw new Error("Discovery read failed");
	const output: string[] = [];
	let remaining = maxCharacters;
	for (const value of values) {
		const raw =
			typeof value === "string"
				? value
				: JSON.stringify(value, (key, field) => (credentials.test(key) ? undefined : field));
		const text = raw
			.replaceAll(token, "[redacted]")
			.replace(/\b(?:Bearer\s+[^\s"']+|xox[baprs]-[\w-]+)/gi, "[redacted]")
			.replace(/[\p{Cc}\p{Bidi_Control}]/gu, (char) => (char === "\n" ? char : " "));
		if (text.length > remaining) {
			output.push(`${text.slice(0, remaining)}\n[truncated]`);
			break;
		}
		output.push(text);
		remaining = Math.max(0, remaining - text.length - 1);
	}
	return output;
}

function messages(block: string): string[] {
	const value = parse(block);
	const rows = record(value) ? (value.messages ?? value.matches ?? value.results) : value;
	if (!Array.isArray(rows)) return [block];
	return rows.map((row) => JSON.stringify(row));
}

// Store only canonical evidence, never the messages. Slack may supply a
// cross-source link, but a key alone there doesn't identify a Jira tenant.
export function evidence(scopes: string[]) {
	const links = new Set<string>();
	const related: { slack: Set<string>; jira: Set<string> }[] = [];
	const hosts = new Set<string>();
	const sites = new Map<string, string>();
	return {
		slack(blocks: string[], thread: boolean) {
			for (const text of thread ? [blocks.join("\n")] : blocks.flatMap(messages)) {
				const slack = new Set<string>();
				const jira = new Set<string>();
				for (const [, url, host, channel] of text.matchAll(evidenceLink)) {
					if (!url || (channel && !slackChannelAllowed(channel, scopes))) continue;
					links.add(url);
					if (host) hosts.add(host);
					(host ? slack : jira).add(url);
				}
				if (jira.size && (thread || slack.size === 1)) related.push({ slack, jira });
			}
		},
		resources(text: string) {
			const site = z.object({
				id: z.string().regex(/^[\w-]{1,128}$/),
				url: z.string().regex(/^https:\/\/[a-z0-9-]{1,63}\.atlassian\.net\/?$/),
			});
			for (const block of text.split("\n")) {
				const value = parse(block);
				const resources = record(value) ? (value.resources ?? value) : value;
				for (const entry of Array.isArray(resources) ? resources : [resources]) {
					const resource = site.safeParse(entry);
					if (resource.success) sites.set(resource.data.id, new URL(resource.data.url).hostname);
				}
			}
		},
		site(id: unknown) {
			const host = typeof id === "string" && sites.get(id);
			if (!host)
				throw new Error(
					"Select an authorized Jira site using jira_getAccessibleAtlassianResources first",
				);
			return host;
		},
		jira(text: string, host: string) {
			hosts.add(host);
			const base = `https://${host}/browse/`;
			for (const [, url] of text.matchAll(evidenceLink)) {
				if (url?.startsWith(base)) links.add(url);
			}
			const keys =
				/(?:"(?:key|issueKey)"\s*:\s*"|^(?:#{1,6} )?)([A-Z][A-Z0-9_]*-[1-9]\d*)(?=[":\s]|$)/gm;
			for (const [, key] of text.matchAll(keys)) {
				if (key) links.add(base + key);
			}
		},
		hasEvidence: (url: string) => links.has(url),
		hasCrossLink: (slackUrl: string, jiraUrl: string) =>
			related.some(({ slack, jira }) => slack.has(slackUrl) && jira.has(jiraUrl)),
		linkedIssue(slackUrl: string) {
			const links = new Set(
				related.flatMap(({ slack, jira }) => (slack.has(slackUrl) ? [...jira] : [])),
			);
			return links.size === 1 ? links.values().next().value : undefined;
		},
		label: () => (hosts.size === 1 ? hosts.values().next().value : undefined),
	};
}
