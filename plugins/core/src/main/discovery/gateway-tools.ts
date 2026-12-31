import { z } from "zod";

type Read = {
	description: string;
	schema: z.ZodType<Record<string, unknown>>;
	metadata?: boolean;
};

const query = z.string().trim().min(1).max(1024);
const cursor = z.string().min(1).max(2048).optional();
const timestamp = z.string().regex(/^\d{10}(?:\.\d{1,6})?$/);

/** Unix seconds from the other ways the agent writes a time. Anything else is left to be rejected. */
function unixSeconds(value: unknown) {
	const text = typeof value === "number" ? String(value) : value;
	if (typeof text !== "string") return value;
	if (/^\d{13}$/.test(text)) return text.slice(0, 10);
	const isDate = z.iso.date().safeParse(text).success;
	if (!isDate && !z.iso.datetime({ offset: true, local: true }).safeParse(text).success)
		return text;
	// Without an offset, JavaScript would read a date and time in this computer's time zone.
	const hasOffset = isDate || /(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
	return String(Math.floor(Date.parse(hasOffset ? text : `${text}Z`) / 1000));
}
const time = z
	.preprocess(
		unixSeconds,
		// A check instead of a pattern, which would tell the agent that dates aren't allowed.
		z
			.string()
			.refine(
				(value) => timestamp.safeParse(value).success,
				"must be Unix seconds or an ISO 8601 date, such as 2026-01-31",
			),
	)
	.describe("Unix seconds, or an ISO 8601 date or time. A date alone means 00:00 UTC.")
	.optional();

/** Asking for more than a page holds gets a full page; the rest is behind its cursor. */
const upTo = (max: number) =>
	z
		.preprocess(
			(value) => (typeof value === "number" && value > max ? max : value),
			z.int().min(1).max(max),
		)
		.optional();
const response_format = z.enum(["detailed", "concise"]).optional();
const lookup = {
	query: query.optional(),
	keywords: z.array(z.string().min(1).max(128)).max(20).optional(),
	natural_language_query: z.string().max(1024).optional(),
	limit: upTo(20),
	cursor,
	response_format,
};

function types(allowed: ReadonlySet<string>) {
	const choices = `one or more of ${[...allowed].join(",")}, separated by commas`;
	return z
		.preprocess(
			(value) => (Array.isArray(value) ? value.join(",") : value),
			z
				.string()
				.max(64)
				.transform((value) => value.replace(/\s+/g, ""))
				.refine(
					(value) => value.split(",").every((type) => allowed.has(type)),
					`must be ${choices}`,
				),
		)
		.describe(choices)
		.optional();
}

export function slackChannelAllowed(id: string, scopes: string[]) {
	if (id.startsWith("D")) return scopes.includes("search:read.im");
	// G can be either a private channel or a group DM. If the grant could
	// read both, don't use history to bypass withheld group DM search.
	if (id.startsWith("G") && scopes.includes("mpim:history"))
		return scopes.includes("search:read.mpim");
	return true;
}

const UNSELECTIVE = "give a query, keywords or filters";

// The grant and our own schemas define authority. A remote listing can only
// remove tools, never add one or widen its arguments via a readOnlyHint.
export function slackReads(scopes: string[]) {
	const reads = new Map<string, Read>();
	const scopeByType = {
		public_channel: "channels",
		private_channel: "groups",
		im: "im",
		mpim: "mpim",
	};
	const granted = new Set(scopes);
	const searchable = new Set(
		Object.keys(scopeByType).filter((type) =>
			granted.has(`search:read.${type.replace("_channel", "")}`),
		),
	);
	if (searchable.size) {
		const search = {
			...lookup,
			filters: query.optional(),
			only_my_channels: z.boolean().optional(),
			// Files are numbered as separate results, and nothing here can cite one.
			content_types: z.literal("messages").default("messages"),
			sort: z.enum(["score", "timestamp"]).optional(),
			sort_dir: z.enum(["asc", "desc"]).optional(),
			before: time,
			after: time,
			include_bots: z.boolean().optional(),
			include_context: z.boolean().optional(),
		};
		const selective = (args: {
			query?: string | undefined;
			filters?: string | undefined;
			keywords?: string[] | undefined;
		}) => Boolean(args.query || args.filters || args.keywords?.length);
		if (searchable.has("public_channel"))
			reads.set("slack_search_public", {
				description: "Search public Slack messages using keywords or Slack filters.",
				schema: z.strictObject(search).refine(selective, UNSELECTIVE),
			});
		reads.set("slack_search_public_and_private", {
			description: `Search messages using keywords or Slack filters. Comma-separated channel_types: ${[...searchable].join(",")}.`,
			schema: z
				.strictObject({ ...search, channel_types: types(searchable) })
				.refine(selective, UNSELECTIVE),
		});
		reads.set("slack_search_channels", {
			description: "Find Slack conversations by name.",
			metadata: true,
			schema: z
				.strictObject({ ...lookup, channel_types: types(searchable) })
				.refine(selective, UNSELECTIVE),
		});
	}
	const listable = new Set(
		Object.entries(scopeByType)
			.filter(
				([type, scope]) =>
					granted.has(`${scope}:read`) && (type.endsWith("_channel") || searchable.has(type)),
			)
			.map(([type]) => type),
	);
	if (listable.size) {
		reads.set("slack_list_user_channels", {
			description: `List joined Slack conversations. Comma-separated types: ${[...listable].join(",")}.`,
			metadata: true,
			schema: z.strictObject({
				types: types(listable),
				cursor,
				limit: upTo(100),
				exclude_archived: z.boolean().optional(),
				name_prefix: z.string().max(80).optional(),
				format: z.enum(["full", "names_only", "ids_only"]).optional(),
			}),
		});
	}
	const history = Object.values(scopeByType).filter(
		(type) =>
			granted.has(`${type}:history`) &&
			(type === "channels" || type === "groups" || searchable.has(type)),
	);
	if (history.length) {
		// Slack may retain a C prefix after channel conversion. The provider
		// checks actual channel membership and public/private visibility.
		const page = {
			channel_id: z
				.string()
				.regex(
					/^[CDG][A-Z0-9]{2,31}$/,
					"must be a conversation ID such as C0123ABCD, not a name or a person's ID",
				)
				.refine((id) => {
					if (!slackChannelAllowed(id, scopes)) return false;
					if (id.startsWith("D")) return history.includes("im");
					if (id.startsWith("G")) return history.includes("groups") || history.includes("mpim");
					return history.includes("channels") || history.includes("groups");
				}, "the person did not grant access to this kind of conversation"),
			limit: upTo(100),
			cursor,
			oldest: time,
			latest: time,
			response_format,
		};
		reads.set("slack_read_channel", {
			description: "Read recent Slack conversation history.",
			schema: z.strictObject(page),
		});
		reads.set("slack_read_thread", {
			description: "Read a Slack thread using its parent message_ts.",
			schema: z.strictObject({ ...page, message_ts: timestamp }),
		});
	}
	if (granted.has("users:read"))
		reads.set("slack_read_user_profile", {
			description: "Read a Slack profile. Omit user_id for the connected user.",
			metadata: true,
			schema: z.strictObject({
				user_id: z
					.string()
					.regex(/^[UW][A-Z0-9]{2,31}$/)
					.optional(),
				response_format,
			}),
		});
	if (granted.has("search:read.users"))
		reads.set("slack_search_users", {
			description: "Find Slack users by name.",
			metadata: true,
			schema: z
				.strictObject(lookup)
				.refine((args) => args.query || args.keywords?.length, "give a query or keywords"),
		});
	return reads;
}

const cloudId = z.string().min(1).max(128);
const view = z.enum(["compact", "evidence", "full"]).optional();
const fields = z
	.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/))
	.max(30)
	.optional();
const maxResults = upTo(50);
const issueIdOrKey = z.string().regex(/^(?:[A-Z][A-Z0-9_]{0,30}-)?[1-9]\d{0,17}$/);
const page = { issueIdOrKey, maxResults, startAt: z.int().min(0).max(10000).optional() };

export function jiraReads(scopes: string[], advertised: Set<string>) {
	const reads = new Map<string, Read>();
	reads.set("getAccessibleAtlassianResources", {
		description: "List authorized Jira sites. Use a returned cloudId before reading issues.",
		schema: z.strictObject({}),
		metadata: true,
	});
	if (scopes.includes("read:me"))
		reads.set("atlassianUserInfo", {
			description: "Identify the connected Atlassian user.",
			schema: z.strictObject({}),
			metadata: true,
		});
	const operations = new Map<string, { description: string; inputs: z.ZodObject }>();
	if (scopes.includes("search:jira:agent-interface"))
		operations.set("searchJiraIssuesUsingJql", {
			description: "Search issues with JQL on an authorized Jira site.",
			inputs: z.strictObject({ jql: query, maxResults, fields, nextPageToken: cursor }),
		});
	if (scopes.includes("read:jira:agent-interface")) {
		operations.set("getJiraIssue", {
			description: "Read a Jira issue by key or ID.",
			inputs: z.strictObject({ issueIdOrKey, fields }),
		});
		operations.set("listJiraIssueComments", {
			description: "Read Jira issue comments, newest first with orderBy -created.",
			inputs: z.strictObject({
				...page,
				orderBy: z.enum(["created", "-created", "+created"]).optional(),
			}),
		});
		operations.set("listJiraIssueChangelogs", {
			description: "Read changes to a Jira issue.",
			inputs: z.strictObject(page),
		});
	}
	for (const [name, { description, inputs }] of operations) {
		reads.set(name, { description, schema: inputs.extend({ cloudId, view }) });
	}
	if (operations.size && advertised.has("executeRead")) {
		reads.set("discover", {
			description:
				"Find read operations for Jira issues, comments or changes. Include Jira in the query.",
			schema: z.strictObject({ query: query.regex(/jira/i, "must mention Jira") }),
			metadata: true,
		});
		reads.set("executeRead", {
			description:
				"Run only a listed or discovered Jira issue read. Put cloudId and view outside inputs.",
			schema: z
				.strictObject({
					cloudId,
					view,
					name: z.enum([...operations.keys()]),
					inputs: z.union(
						[...operations.values()].map((op) => op.inputs),
						"must be the inputs of the named operation",
					),
				})
				.refine(
					({ name, inputs }) =>
						advertised.has(name) && operations.get(name)?.inputs.safeParse(inputs).success,
					"inputs must be those of the named operation, and it must be listed or discovered first",
				),
		});
	}
	return reads;
}
