import type { CallToolResult } from "@modelcontextprotocol/client";
import { z } from "zod";

import type { DiscoveryIssue } from "../../contracts";
import { InvalidArguments } from "./arguments";
import { slackChannelAllowed } from "./gateway-tools";

export const maxCharacters = 20_000;
const evidenceLink =
	/(?:^|[\s"'(<[])(https:\/\/([a-z0-9-]{1,63}(?:\.enterprise)?\.slack\.com)\/archives\/([CDG][A-Z0-9]{2,31})\/p\d{16}|https:\/\/[a-z0-9-]{1,63}\.atlassian\.net\/browse\/[A-Z][A-Z0-9_]*-[1-9]\d*|https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[\w.-]{1,100}\/(?:pull|issues)\/[1-9]\d*)(?=$|[\s"'|>)\]?,#/]|\.(?:\s|$))/g;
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

/** Removes credentials and invisible formatting before text reaches the agent or a card. */
export function clean(text: string, token?: string) {
	return (token ? text.replaceAll(token, "[redacted]") : text)
		.replace(
			/\b(?:Bearer\s+[^\s"']+|xox[baprs]-[\w-]+|gh[opsur]_\w+|github_pat_\w+)/gi,
			"[redacted]",
		)
		.replace(/[\p{Cc}\p{Bidi_Control}]/gu, (char) => (char === "\n" ? char : " "));
}

/** Slack sends a page as text inside a JSON envelope: a search as results, a history as messages. */
export function slackPages(
	result: CallToolResult,
	token: string,
	field: "results" | "messages" | "profile",
) {
	const values = result.content.map((block) => (block.type === "text" ? parse(block.text) : null));
	return [...values, result.structuredContent].flatMap((value) => {
		const page = record(value) ? value[field] : value;
		return typeof page === "string" ? [clean(page, token)] : [];
	});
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
		const text = clean(raw, token);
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

/** `C123/p1792000000000100`, which is all a channel or thread read reveals of a permalink. */
export const messageKey = (url: string) => url.replace(/^.*\/archives\//, "");

function displayName(value: unknown) {
	const name = record(value) ? (value.displayName ?? value.name) : value;
	return typeof name === "string" ? name.trim().slice(0, 128) || undefined : undefined;
}

// The preview is inert text, even when Jira sends rich content instead of Markdown.
function issueText(node: unknown, depth = 0): string {
	if (typeof node === "string") {
		if (!/^\s*<(?:p|div|ul|ol|h[1-6]|table|pre|blockquote)\b/i.test(node)) return node;
		return node
			.replace(/<(?:br\b[^>]*|\/(?:p|div|li|h[1-6]|tr|pre|blockquote))>/gi, "\n")
			.replace(/<[^<>]+>/g, "")
			.replaceAll("&lt;", "<")
			.replaceAll("&gt;", ">")
			.replaceAll("&amp;", "&");
	}
	if (!record(node) || depth > 16) return "";
	if (node.type === "text" && typeof node.text === "string") return node.text;
	if (node.type === "hardBreak") return "\n";
	if (!Array.isArray(node.content)) return "";
	const body = node.content.map((child) => issueText(child, depth + 1)).join("");
	if (node.type === "listItem") return `- ${body}`;
	return node.type === "paragraph" || node.type === "heading" ? `${body}\n` : body;
}

// Never infer an issue preview from a mention in another issue's description or comments.
function rememberIssues(block: string, base: string, issues: Map<string, DiscoveryIssue>) {
	const parsed = parse(block);
	const data = record(parsed) ? (parsed.data ?? parsed) : parsed;
	const rows = record(data) ? (data.issues ?? data.issue ?? data) : data;
	for (const row of Array.isArray(rows) ? rows : [rows]) {
		if (!record(row)) continue;
		const key = row.key ?? row.issueKey;
		if (typeof key !== "string" || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key)) continue;
		const fields = record(row.fields) ? { ...row, ...row.fields } : row;
		const summary = fields.summary;
		if (typeof summary !== "string" || !summary.trim()) continue;
		const description = issueText(fields.description).trim();
		const issue: DiscoveryIssue = {
			...issues.get(base + key),
			summary: summary.trim().slice(0, 512),
		};
		if ("description" in fields)
			issue.description =
				description.length > 2000 ? `${description.slice(0, 1997)}...` : description || undefined;
		for (const field of ["status", "priority", "assignee"] as const) {
			if (field in fields) issue[field] = displayName(fields[field]);
		}
		issues.set(base + key, issue);
	}
}

const isGithub = (url: string) => url.startsWith("https://github.com/");

// Slack may supply a cross-source link, but a key alone there doesn't identify a Jira tenant.
export function evidence(scopes: string[]) {
	const issues = new Map<string, DiscoveryIssue>();
	const links = new Set<string>();
	/** Slack messages with the Jira and GitHub links found alongside them. */
	const related: { slack: Set<string>; linked: Set<string> }[] = [];
	const hosts = new Set<string>();
	/** Messages seen in a channel or thread, which Slack lists by timestamp and never links. */
	const read = new Set<string>();
	const sites = new Map<string, string>();
	/** The one link of a kind beside a message. Several could each be what it is about. */
	function onlyLink(slackUrl: string, kind: (url: string) => boolean) {
		const links = new Set(
			related.flatMap(({ slack, linked }) =>
				slack.has(messageKey(slackUrl)) ? [...linked].filter(kind) : [],
			),
		);
		return links.size === 1 ? links.values().next().value : undefined;
	}
	return {
		slack(blocks: string[], thread: boolean) {
			for (const text of thread ? [blocks.join("\n")] : blocks.flatMap(messages)) {
				const slack = new Set<string>();
				const linked = new Set<string>();
				for (const [, url, host, channel] of text.matchAll(evidenceLink)) {
					if (!url || (channel && !slackChannelAllowed(channel, scopes))) continue;
					links.add(url);
					if (host) hosts.add(host);
					if (host) slack.add(messageKey(url));
					else linked.add(url);
				}
				if (linked.size && (thread || slack.size === 1)) related.push({ slack, linked });
			}
		},
		// Message text can imitate a timestamp line. At worst that vouches for a
		// dead link in the channel this run was already allowed to read.
		history(pages: string[], channel: string, thread: boolean) {
			const sections = thread
				? [pages.join("\n")]
				: pages.flatMap((page) => page.split(/^(?==== Message from )/m));
			for (const text of sections) {
				const slack = new Set(
					[...text.matchAll(/^Message TS: (\d{10})\.(\d{6})[ \t]*$/gm)].map(
						([, seconds, micros]) => `${channel}/p${seconds}${micros}`,
					),
				);
				const linked = new Set(
					[...text.matchAll(evidenceLink)].flatMap(([, url, host]) => (url && !host ? [url] : [])),
				);
				for (const key of slack) read.add(key);
				for (const url of linked) links.add(url);
				if (linked.size && slack.size && (thread || slack.size === 1))
					related.push({ slack, linked });
			}
		},
		resources(text: string) {
			const id = z.string().regex(/^[\w-]{1,128}$/);
			const url = z.string().regex(/^https:\/\/[a-z0-9-]{1,63}\.atlassian\.net\/?$/);
			// Atlassian renamed id to cloudId when it wrapped its answers in data.
			const site = z.union([
				z.object({ cloudId: id, url }),
				z.object({ id, url }).transform((entry) => ({ cloudId: entry.id, url: entry.url })),
			]);
			for (const block of text.split("\n")) {
				const parsed = parse(block);
				const value = record(parsed) ? (parsed.data ?? parsed) : parsed;
				const resources = record(value) ? (value.resources ?? value) : value;
				for (const entry of Array.isArray(resources) ? resources : [resources]) {
					const resource = site.safeParse(entry);
					if (!resource.success) continue;
					// Atlassian also accepts a site's hostname wherever it takes a cloudId.
					const host = new URL(resource.data.url).hostname;
					sites.set(resource.data.cloudId, host).set(host, host);
				}
			}
		},
		site(id: unknown) {
			const host = typeof id === "string" && sites.get(id);
			if (!host)
				throw new InvalidArguments([
					{
						argument: "cloudId",
						rule: "select an authorized Jira site using jira_getAccessibleAtlassianResources first",
					},
				]);
			return host;
		},
		jira(blocks: string[], host: string, operation: unknown) {
			hosts.add(host);
			const base = `https://${host}/browse/`;
			if (operation === "getJiraIssue" || operation === "searchJiraIssuesUsingJql") {
				for (const block of blocks) rememberIssues(block, base, issues);
			}
			const text = blocks.join("\n");
			for (const [, url] of text.matchAll(evidenceLink)) {
				if (url?.startsWith(base)) links.add(url);
			}
			const keys =
				/(?:"(?:key|issueKey)"\s*:\s*"|^(?:#{1,6} )?)([A-Z][A-Z0-9_]*-[1-9]\d*)(?=[":\s]|$)/gm;
			for (const [, key] of text.matchAll(keys)) {
				if (key) links.add(base + key);
			}
		},
		issue: (url: string) => issues.get(url),
		hasEvidence(url: string) {
			if (links.has(url)) return true;
			const [, host] = /^https:\/\/([^/]+)\/archives\//.exec(url) ?? [];
			return host !== undefined && hosts.has(host) && read.has(messageKey(url));
		},
		hasCrossLink: (slackUrl: string, url: string) =>
			related.some(({ slack, linked }) => slack.has(messageKey(slackUrl)) && linked.has(url)),
		linkedIssue: (slackUrl: string) => onlyLink(slackUrl, (url) => !isGithub(url)),
		linkedGithubItem: (slackUrl: string) => onlyLink(slackUrl, isGithub),
		label: () => (hosts.size === 1 ? hosts.values().next().value : undefined),
	};
}
