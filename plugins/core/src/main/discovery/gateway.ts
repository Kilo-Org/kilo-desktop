import {
	Client,
	StreamableHTTPClientTransport,
	type CallToolResult,
} from "@modelcontextprotocol/client";
import { z } from "zod";

import type { DiscoveryGithubItem, DiscoveryIssue, DiscoveryMessage } from "../../contracts";
import { parseArguments } from "./arguments";
import type { Grant } from "./authorization";
import { evidence, messageKey, readText, slackPages } from "./gateway-results";
import { jiraReads, slackReads } from "./gateway-tools";
import type { DiscoveryTool } from "./runner";
import {
	channelPlace,
	nameMentions,
	newestMessage,
	pageShape,
	profileFields,
	searchedMessages,
	searchedPerson,
	threadMessages,
	unnamedMentions,
	type FoundMessage,
	type Place,
} from "./slack-messages";
import { slackPhoto } from "./slack-photo";

const endpoints = {
	slack: "https://mcp.slack.com/mcp",
	jira: "https://mcp.atlassian.com/v2/mcp",
};

/** What an investigation needs from any source, however that source is reached. */
export interface DiscoveryGateway {
	readonly tools: readonly DiscoveryTool[];
	close(): Promise<void>;
	/** Whether a read that can support a proposal succeeded. */
	checked(): boolean;
	revoked(): boolean;
	/** Whether this run read what the link points at. */
	hasEvidence(url: string): boolean;
	label(): string | undefined;
	/** Why the results are incomplete, in words for the person. */
	problem?(): string | undefined;
	/** Whether a Slack message explicitly links to `other`. */
	hasCrossLink?(slackUrl: string, other: string): boolean;
	linkedIssue?(slackUrl: string): string | undefined;
	linkedGithubItem?(slackUrl: string): string | undefined;
	quote?(slackUrl: string): Promise<DiscoveryMessage | undefined>;
	issue?(jiraUrl: string): DiscoveryIssue | undefined;
	githubItem?(githubUrl: string): DiscoveryGithubItem | undefined;
	/** The person's own recently merged pull requests as JSON, or undefined if unknown. */
	recentlyMerged?(): string | undefined;
}

type Profile = { name?: string; photo?: string };

/** A single run owns this client, its evidence and the messages it found. Closing
 * stops dispatch, but leaves the evidence available to verify final proposals.
 * Quote messages before closing: looking up their authors needs the client. */
export async function openGateway(
	source: "slack" | "jira",
	grant: Grant,
	signal: AbortSignal,
	fetcher: typeof fetch = fetch,
	/** Told the layout of the pages that should have held a cited message but didn't. */
	unquoted: (shapes: string[][][]) => void = () => {},
) {
	const results = evidence(grant.scopes);
	const options = { signal, timeout: 15_000 };
	let revoked = false;
	const failure = () => new Error(revoked ? "Reconnect required" : "Discovery read failed");
	const client = new Client({ name: "kilo-desktop", version: "1" }, { listMaxPages: 8 });
	const token = grant.token ?? "";
	if (signal.aborted || !token) throw failure();
	const transport = new StreamableHTTPClientTransport(new URL(endpoints[source]), {
		requestInit: { headers: { Authorization: `Bearer ${token}` } },
		async fetch(url, init) {
			// Legacy MCP cancels the RPC, not its HTTP request or response stream.
			const signals = [signal, AbortSignal.timeout(options.timeout)];
			if (init?.signal) signals.push(init.signal);
			const response = await fetcher(url, {
				...init,
				signal: AbortSignal.any(signals),
				credentials: "omit",
				redirect: "error",
				cache: "no-store",
			});
			if (response.status === 401) revoked = true;
			return response;
		},
	});
	const available = new Set<string>();
	try {
		await client.connect(transport, options);
		const { tools } = await client.listTools({}, options);
		for (const tool of tools) available.add(tool.name);
	} catch {
		await client.close();
		throw failure();
	}
	const reads = source === "slack" ? slackReads(grant.scopes) : jiraReads(grant.scopes, available);
	let checked = false;
	const messages = new Map<string, FoundMessage>();
	const places = new Map<string, Place>();
	const names = new Map<string, string>();
	const people = new Map<string, Promise<Profile>>();
	const self = grant.accountId.split(":").at(-1);

	function remember(found: FoundMessage[]) {
		for (const message of found) {
			messages.set(message.key, message);
			names.set(message.author.id, message.author.name);
		}
	}
	/** A conversation read by Kilo itself, under the same limits as the agent's. */
	async function readPages(name: "slack_read_thread" | "slack_read_channel", args: object) {
		const parsed = reads.get(name)?.schema.safeParse(args);
		if (!parsed?.success || !available.has(name)) return [];
		return client
			.callTool({ name, arguments: parsed.data }, { signal, timeout: 5_000 })
			.then((result) => slackPages(result, token, "messages"))
			.catch(() => []);
	}
	async function findMessage(key: string) {
		const [channel_id = "", stamp = ""] = key.split("/p");
		if (messages.has(key)) return messages.get(key);
		const dotted = (ts: string) => `${ts.slice(0, 10)}.${ts.slice(10)}`;
		const thread = await readPages("slack_read_thread", { channel_id, message_ts: dotted(stamp) });
		remember(thread.flatMap((page) => threadMessages(page, channel_id)));
		if (messages.has(key)) return messages.get(key);
		// One microsecond later, so the message is included whether or not `latest` is inclusive.
		const latest = dotted(String(BigInt(stamp) + 1n));
		const history = await readPages("slack_read_channel", { channel_id, latest, limit: 1 });
		remember(history.flatMap((page) => newestMessage(page, channel_id)));
		if (!messages.has(key)) unquoted([thread, history].map((pages) => pages.map(pageShape)));
		return messages.get(key);
	}
	async function findPlace(channel_id: string, author: FoundMessage["author"]): Promise<Place> {
		const known = places.get(channel_id);
		if (known) return known;
		if (channel_id.startsWith("D"))
			return { direct: true, conversation: author.id === self ? "Direct message" : author.name };
		const [page = ""] = await readPages("slack_read_channel", { channel_id, limit: 1 });
		const place = channelPlace(page);
		if (place) places.set(channel_id, place);
		return place ?? { direct: false, conversation: "unknown channel" };
	}
	async function lookUp(id: string): Promise<Profile> {
		const lookup = { signal, timeout: 5_000 };
		let displayName = names.get(id);
		const download = (url: string | undefined) =>
			slackPhoto(
				url,
				fetcher,
				AbortSignal.any([signal, AbortSignal.timeout(lookup.timeout)]),
			).catch(() => undefined);
		const profile = "slack_read_user_profile";
		const args = reads.get(profile)?.schema.safeParse({ user_id: id, response_format: "detailed" });
		if (args?.success && available.has(profile)) {
			const result = await client
				.callTool({ name: profile, arguments: args.data }, lookup)
				.catch(() => undefined);
			if (result && !result.isError) {
				for (const page of slackPages(result, token, "profile")) {
					const found = profileFields(page, id);
					if (!found) continue;
					displayName ??= found.name;
					const photo = await download(found.photo);
					if (photo) return { ...(displayName && { name: displayName }), photo };
					break;
				}
			}
		}
		const name = "slack_search_users";
		const fallback = displayName ? { name: displayName } : {};
		if (!reads.has(name) || !available.has(name) || revoked) return fallback;
		const plainName = displayName?.replace(/\s+\([^()]+\)$/, "").trim();
		for (const query of new Set([id, displayName, plainName])) {
			if (!query || revoked || signal.aborted) continue;
			const result = await client
				.callTool({ name, arguments: { query, limit: 5 } }, lookup)
				.catch(() => undefined);
			if (!result || result.isError) continue;
			const found = slackPages(result, token, "results").flatMap((page) => {
				const match = searchedPerson(page, id);
				return match ? [match] : [];
			})[0];
			if (!found) continue;
			const photo = await download(found.photo);
			return { ...(found.name && { name: found.name }), ...(photo && { photo }) };
		}
		return fallback;
	}
	function person(id: string) {
		const known = people.get(id) ?? lookUp(id).catch((): Profile => ({}));
		people.set(id, known);
		return known;
	}
	/** The message behind a link this run verified, or undefined if Slack no longer returns it. */
	async function quote(url: string): Promise<DiscoveryMessage | undefined> {
		const key = messageKey(url);
		const message = await findMessage(key);
		if (!message) return undefined;
		const { author, text } = message;
		const unknown = unnamedMentions(text).filter((id) => !names.has(id));
		const [place, { photo }] = await Promise.all([
			findPlace(key.split("/")[0]!, author),
			person(author.id),
			...unknown.slice(0, 3).map(async (id) => {
				const { name } = await person(id);
				if (name) names.set(id, name);
			}),
		]);
		return {
			...place,
			url,
			author: author.name,
			text: nameMentions(text, (id) => names.get(id)),
			...(photo && { avatar: photo }),
		};
	}
	return {
		tools: [...reads]
			.filter(([name]) => available.has(name))
			.map<DiscoveryTool>(([name, read]) => ({
				name: source === "slack" ? name : `jira_${name}`,
				description: read.description,
				inputSchema: z.toJSONSchema(read.schema, { io: "input" }),
				async execute(args: Record<string, unknown>) {
					if (signal.aborted || revoked) throw failure();
					const input = parseArguments(read.schema, args);
					const site =
						source === "jira" && !read.metadata ? results.site(input.cloudId) : undefined;
					let result: CallToolResult;
					let blocks: string[] | null;
					try {
						result = await client.callTool({ name, arguments: input }, options);
						blocks = readText(result, token);
					} catch {
						throw failure();
					}
					if (!blocks) revoked = true;
					if (!blocks || signal.aborted || revoked) throw failure();
					const data = blocks.join("\n");
					if (name === "getAccessibleAtlassianResources") results.resources(data);
					if (name === "discover") {
						for (const [, operation] of data.matchAll(/"name":"(\w+)"/g)) {
							if (operation && reads.has(operation)) available.add(operation);
						}
					}
					if (!read.metadata) {
						if (site) results.jira(blocks, site, name === "executeRead" ? input.name : name);
						else results.slack(blocks, name === "slack_read_thread");
						if (typeof input.channel_id === "string") {
							const channel = input.channel_id;
							const pages = slackPages(result, token, "messages");
							results.history(pages, channel, name === "slack_read_thread");
							remember(pages.flatMap((page) => threadMessages(page, channel)));
						}
						if (name.startsWith("slack_search_public")) {
							for (const page of slackPages(result, token, "results")) {
								const found = searchedMessages(page, self);
								remember(found.messages);
								for (const [channel, place] of found.places) places.set(channel, place);
								for (const { id, name } of found.people) if (name) names.set(id, name);
							}
						}
						checked = true;
					}
					return JSON.stringify({ source, untrusted: true, data });
				},
			})),
		close: () => client.close(),
		checked: () => checked,
		revoked: () => revoked,
		hasEvidence: results.hasEvidence,
		hasCrossLink: results.hasCrossLink,
		linkedIssue: results.linkedIssue,
		linkedGithubItem: results.linkedGithubItem,
		issue: results.issue,
		quote,
		label: results.label,
	};
}
