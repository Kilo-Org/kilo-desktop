import { toolResultText, type ToolCallProps } from "@kilo-desktop/plugin-chat/contracts";

import { PAGES_MCP_TOOLS, type PagesMcpToolName } from "../contracts";

export interface KnownPageEntry {
	readonly id: string;
	readonly title?: string | undefined;
	readonly url?: string | undefined;
}

export interface ParsedPagesToolCall {
	/** Normalized lowercase MCP server alias (prefix before `_`). */
	readonly server: string;
	readonly localTool: PagesMcpToolName;
	readonly liveVerb: string;
	readonly doneVerb: string;
	/** Page or project id when the call targets a single document. */
	readonly targetId?: string | undefined;
	readonly targetKind: "page" | "project" | "collection";
	/** Direct title from output, args, or a `set_title` edit op (before cache lookup). */
	readonly title?: string | undefined;
	/** Validated `http:` / `https:` URL from the call's output. */
	readonly url?: string | undefined;
	/** Compact secondary detail (query, result count, edit count, section, or source). */
	readonly detail?: string | undefined;
	/** Error detail extracted from a failing call's output or status. */
	readonly errorMessage?: string | undefined;
	/** `{ id, title, url }` entries learned from this call for the window's title cache. */
	readonly learned: readonly KnownPageEntry[];
}

const KNOWN_TOOLS = new Set<string>(PAGES_MCP_TOOLS);
const PAGES_PATH_RE = /\/(?:p|project)\/[^/]+/;
const PAGES_UPLOAD_PATH_RE = /\/api\/(?:pages|projects)\//;
const PAGES_PROJECT_ID_RE = /^prj_/;
const PAGES_REVISION_RE = /^r\d+$/;
const PAGES_COMMENT_REVISION_RE = /^c\d+$/;
const PAGES_SOURCE_REVISION_RE = /^s\d+$/;
const AUTOMERGE_NODE_ID_RE = /^\d+@[0-9a-f]+$/i;

const PAGES_EDIT_OPS = new Set([
	"set_title",
	"set_footnote",
	"insert_markdown",
	"insert_image",
	"set_image",
	"insert_node",
	"delete_node",
	"replace_nodes",
	"move_nodes",
	"replace_match",
	"format_match",
	"set_node",
	"set_source",
	"delete_source",
	"set_view",
]);

const PAGES_RECORD_KEYS = [
	"trash_root_id",
	"location_revision",
	"document_id",
	"preview_token",
	"superseded",
	"applied",
	"content_updated_at",
] as const;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function safeExternalUrl(value: unknown): string | undefined {
	const raw = nonEmptyString(value);
	if (!raw) return undefined;
	try {
		const parsed = new URL(raw);
		return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
	} catch {
		return undefined;
	}
}

function splitMcpToolName(toolName: string): { server: string; local: PagesMcpToolName } | null {
	const sep = toolName.indexOf("_");
	if (sep <= 0) return null;
	const server = toolName.slice(0, sep).toLowerCase();
	const local = toolName.slice(sep + 1);
	if (!KNOWN_TOOLS.has(local)) return null;
	return { server, local: local as PagesMcpToolName };
}

export function parseResultJson(result: unknown): JsonRecord | undefined {
	if (
		isRecord(result) &&
		isRecord(result.structuredContent) &&
		Object.keys(result.structuredContent).length > 0
	) {
		return result.structuredContent;
	}
	if (isRecord(result) && !("content" in result)) {
		return isRecord(result.structuredContent) ? result.structuredContent : result;
	}
	const text = toolResultText(result).trim();
	if (!text.startsWith("{")) return undefined;
	try {
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function hasPagesRecordSignature(record: JsonRecord): boolean {
	const url = safeExternalUrl(record.url);
	if (url && PAGES_PATH_RE.test(url)) return true;

	const uploadUrl = safeExternalUrl(record.upload_url);
	if (uploadUrl && PAGES_UPLOAD_PATH_RE.test(uploadUrl)) return true;

	const projectId = nonEmptyString(record.project_id);
	if (projectId && PAGES_PROJECT_ID_RE.test(projectId)) return true;

	const revision = nonEmptyString(record.revision);
	if (revision && PAGES_REVISION_RE.test(revision)) return true;

	const commentRevision = nonEmptyString(record.comment_revision);
	if (commentRevision && PAGES_COMMENT_REVISION_RE.test(commentRevision)) return true;

	const sourceRevision = nonEmptyString(record.source_revision);
	if (sourceRevision && PAGES_SOURCE_REVISION_RE.test(sourceRevision)) return true;

	if (nonEmptyString(record.page_id)) {
		if (PAGES_RECORD_KEYS.some((key) => key in record)) return true;
		if (
			Array.isArray(record.comments) &&
			record.comments.some(
				(item) => isRecord(item) && AUTOMERGE_NODE_ID_RE.test(nonEmptyString(item.node_id) ?? ""),
			)
		) {
			return true;
		}
	}

	return false;
}

function isPagesPayload(output: JsonRecord, server: string): boolean {
	if (hasPagesRecordSignature(output)) return true;

	if (Array.isArray(output.pages)) {
		if (output.pages.length > 0) {
			return output.pages.some((entry) => isRecord(entry) && hasPagesRecordSignature(entry));
		}
		return (
			server.includes("page") ||
			"next_cursor" in output ||
			"has_more" in output ||
			"in_trash" in output
		);
	}

	if (Array.isArray(output.projects)) {
		if (output.projects.length > 0) {
			return output.projects.some((entry) => isRecord(entry) && hasPagesRecordSignature(entry));
		}
		return server.includes("page") || "next_cursor" in output || "has_more" in output;
	}

	if (Array.isArray(output.results)) {
		if (output.results.length > 0) {
			return output.results.some(
				(entry) =>
					isRecord(entry) &&
					Boolean(nonEmptyString(entry.page_id)) &&
					(hasPagesRecordSignature(entry) ||
						"content_updated_at" in entry ||
						Array.isArray(entry.sections)),
			);
		}
		return server.includes("page") || "indexing" in output || "sort" in output;
	}

	if (Array.isArray(output.threads) && ("cursor" in output || "next_before" in output)) {
		if (output.threads.length === 0) return server.includes("page");
		return output.threads.some(
			(entry) =>
				isRecord(entry) &&
				(hasPagesRecordSignature(entry) ||
					AUTOMERGE_NODE_ID_RE.test(nonEmptyString(entry.node_id) ?? "") ||
					server.includes("page")),
		);
	}

	return false;
}

function looksLikePagesArgs(server: string, args: Readonly<Record<string, unknown>>): boolean {
	const projectId = nonEmptyString(args.project_id);
	if (projectId && PAGES_PROJECT_ID_RE.test(projectId)) return true;

	const revision = nonEmptyString(args.revision) ?? nonEmptyString(args.since_revision);
	if (revision && PAGES_REVISION_RE.test(revision)) return true;

	const commentRevision = nonEmptyString(args.since_comment_revision);
	if (commentRevision && PAGES_COMMENT_REVISION_RE.test(commentRevision)) return true;

	const sourceRevision = nonEmptyString(args.source_revision);
	if (sourceRevision && PAGES_SOURCE_REVISION_RE.test(sourceRevision)) return true;

	if (
		Array.isArray(args.operations) &&
		args.operations.some((op) => isRecord(op) && PAGES_EDIT_OPS.has(nonEmptyString(op.op) ?? ""))
	) {
		return true;
	}

	return server.includes("page");
}

function isErrorCall(call: ToolCallProps): boolean {
	if (call.isError) return true;
	return call.status.type === "incomplete" && call.status.reason !== "cancelled";
}

function extractErrorMessage(
	call: ToolCallProps,
	output: JsonRecord | undefined,
): string | undefined {
	if (!isErrorCall(call)) return undefined;
	if (output) {
		const directError = nonEmptyString(output.error);
		if (directError) return directError;
		if (isRecord(output.error)) {
			const nested = nonEmptyString(output.error.message);
			if (nested) return nested;
		}
		const message = nonEmptyString(output.message) ?? nonEmptyString(output.detail);
		if (message) return message;
	}
	const raw = toolResultText(call.result).trim();
	if (raw) return raw;
	if (call.status.type === "incomplete") {
		const statusError = call.status.error;
		if (typeof statusError === "string" && statusError.trim()) return statusError.trim();
		if (isRecord(statusError)) {
			const nested = nonEmptyString(statusError.message);
			if (nested) return nested;
		}
	}
	return undefined;
}

function setTitleFromOperations(args: Readonly<Record<string, unknown>>): string | undefined {
	const operations = args.operations;
	if (!Array.isArray(operations)) return undefined;
	let latest: string | undefined;
	for (const op of operations) {
		if (isRecord(op) && op.op === "set_title") {
			const title = nonEmptyString(op.title);
			if (title) latest = title;
		}
	}
	return latest;
}

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
	return `${count} ${count === 1 ? singular : pluralWord}`;
}

function verbsFor(
	localTool: PagesMcpToolName,
	args: Readonly<Record<string, unknown>>,
	targetKind: "page" | "project" | "collection",
): { liveVerb: string; doneVerb: string } {
	switch (localTool) {
		case "read_page":
			return { liveVerb: "Reading", doneVerb: "Read" };
		case "edit_page":
			return { liveVerb: "Editing", doneVerb: "Edited" };
		case "create_page":
			return { liveVerb: "Creating", doneVerb: "Created" };
		case "read_page_changes":
			return { liveVerb: "Checking changes on", doneVerb: "Checked changes on" };
		case "delete_page":
			return { liveVerb: "Trashing", doneVerb: "Trashed" };
		case "restore_page":
			return { liveVerb: "Restoring", doneVerb: "Restored" };
		case "purge_page":
			return args.action === "preview"
				? { liveVerb: "Previewing purge of", doneVerb: "Previewed purge of" }
				: { liveVerb: "Purging", doneVerb: "Purged" };
		case "move_page":
			return { liveVerb: "Moving", doneVerb: "Moved" };
		case "manage_page_comment":
			switch (args.action) {
				case "add":
					return { liveVerb: "Commenting on", doneVerb: "Commented on" };
				case "reply":
					return { liveVerb: "Replying on", doneVerb: "Replied on" };
				case "resolve":
					return { liveVerb: "Resolving comments on", doneVerb: "Resolved comments on" };
				case "reopen":
					return { liveVerb: "Reopening comment on", doneVerb: "Reopened comment on" };
				case "edit":
					return { liveVerb: "Editing comment on", doneVerb: "Edited comment on" };
				case "delete_message":
					return { liveVerb: "Deleting comment on", doneVerb: "Deleted comment on" };
				default:
					return { liveVerb: "Updating comments on", doneVerb: "Updated comments on" };
			}
		case "list_page_comments":
			return targetKind === "collection"
				? { liveVerb: "Checking comment queue", doneVerb: "Checked comment queue" }
				: { liveVerb: "Reading comments on", doneVerb: "Read comments on" };
		case "read_asset":
			return { liveVerb: "Reading asset on", doneVerb: "Read asset on" };
		case "create_page_asset_upload":
			return { liveVerb: "Uploading asset to", doneVerb: "Uploaded asset to" };
		case "get_access":
			return { liveVerb: "Checking access on", doneVerb: "Checked access on" };
		case "manage_access":
			return { liveVerb: "Updating access on", doneVerb: "Updated access on" };
		case "list_pages":
			return { liveVerb: "Listing pages", doneVerb: "Listed pages" };
		case "search_pages":
			return { liveVerb: "Searching pages", doneVerb: "Searched pages" };
		case "list_projects":
			return targetKind === "project"
				? { liveVerb: "Reading project", doneVerb: "Read project" }
				: { liveVerb: "Listing projects", doneVerb: "Listed projects" };
		case "manage_project":
			return args.action === "update"
				? { liveVerb: "Updating project", doneVerb: "Updated project" }
				: { liveVerb: "Creating project", doneVerb: "Created project" };
		case "delete_project":
			return { liveVerb: "Deleting project", doneVerb: "Deleted project" };
	}
}

function collectEntries(items: unknown, idKey: "page_id" | "project_id"): KnownPageEntry[] {
	if (!Array.isArray(items)) return [];
	const entries: KnownPageEntry[] = [];
	for (const item of items) {
		if (!isRecord(item)) continue;
		const id = nonEmptyString(item[idKey]);
		if (!id) continue;
		const title = nonEmptyString(item.title);
		const url = safeExternalUrl(item.url);
		if (title || url) entries.push({ id, title, url });
	}
	return entries;
}

function detailFor(
	localTool: PagesMcpToolName,
	args: Readonly<Record<string, unknown>>,
	output: JsonRecord | undefined,
): string | undefined {
	switch (localTool) {
		case "read_page": {
			const section = nonEmptyString(args.section);
			if (section) return `#${section}`;
			return args.include_content === false ? "outline" : undefined;
		}
		case "edit_page": {
			const count = Array.isArray(args.operations) ? args.operations.length : 0;
			return count > 1 ? plural(count, "edit") : undefined;
		}
		case "read_page_changes": {
			if (!Array.isArray(output?.changes)) return undefined;
			const count = output.changes.length;
			return count === 0 ? "no changes" : plural(count, "change");
		}
		case "list_page_comments": {
			if (Array.isArray(output?.threads)) return plural(output.threads.length, "thread");
			if (Array.isArray(output?.comments)) return plural(output.comments.length, "thread");
			return undefined;
		}
		case "read_asset":
			return nonEmptyString(output?.source_id) ?? nonEmptyString(args.source_id);
		case "create_page_asset_upload": {
			const source = isRecord(args.source) ? args.source : undefined;
			return nonEmptyString(source?.name) ?? nonEmptyString(source?.source_id);
		}
		case "list_pages":
		case "search_pages": {
			const query = nonEmptyString(args.query);
			const list =
				localTool === "list_pages"
					? Array.isArray(output?.pages)
						? output.pages
						: undefined
					: Array.isArray(output?.results)
						? output.results
						: undefined;
			const parts: string[] = [];
			if (query) parts.push(`"${query}"`);
			if (list) parts.push(plural(list.length, "page"));
			return parts.length > 0 ? parts.join(" · ") : undefined;
		}
		case "list_projects": {
			if (!Array.isArray(output?.projects)) return undefined;
			return plural(output.projects.length, "project");
		}
		default:
			return undefined;
	}
}

/**
 * Parses a Kilo tool call into a Pages transcript summary, or returns `null`
 * when the call does not belong to a Pages MCP server so the transcript can
 * fall back to its default tool row.
 */
export function parsePagesToolCall(call: ToolCallProps): ParsedPagesToolCall | null {
	const split = splitMcpToolName(call.toolName);
	if (!split) return null;

	const output = parseResultJson(call.result);
	const errored = isErrorCall(call);
	if (output) {
		if (
			!isPagesPayload(output, split.server) &&
			!(errored && looksLikePagesArgs(split.server, call.args))
		) {
			return null;
		}
	} else {
		// Completed non-error calls with non-JSON output cannot be verified as Pages.
		if (
			call.status.type === "complete" &&
			!errored &&
			toolResultText(call.result).trim().length > 0
		) {
			return null;
		}
		if (!looksLikePagesArgs(split.server, call.args)) {
			return null;
		}
	}

	const isProjectOnlyTool = split.local === "manage_project" || split.local === "delete_project";
	const pageId = isProjectOnlyTool
		? undefined
		: (nonEmptyString(output?.page_id) ?? nonEmptyString(call.args.page_id));
	const projectId = nonEmptyString(output?.project_id) ?? nonEmptyString(call.args.project_id);

	const isListTool = split.local === "list_pages" || split.local === "search_pages";
	let targetId: string | undefined;
	let targetKind: "page" | "project" | "collection";
	if (isListTool) {
		targetKind = "collection";
	} else if (split.local === "list_projects") {
		if (projectId) {
			targetId = projectId;
			targetKind = "project";
		} else {
			targetKind = "collection";
		}
	} else if (pageId) {
		targetId = pageId;
		targetKind = "page";
	} else if (projectId) {
		targetId = projectId;
		targetKind = "project";
	} else if (split.local === "list_page_comments") {
		targetKind = "collection";
	} else {
		targetKind = isProjectOnlyTool ? "project" : "page";
	}

	const title =
		nonEmptyString(output?.title) ??
		setTitleFromOperations(call.args) ??
		nonEmptyString(call.args.title);
	const url = safeExternalUrl(output?.url);

	const learned: KnownPageEntry[] = [];
	const settledOk = call.status.type === "complete" && !errored;
	if (settledOk) {
		if (targetId && (title || url)) {
			learned.push({ id: targetId, title, url });
		}
		if (split.local === "list_pages") {
			learned.push(...collectEntries(output?.pages, "page_id"));
		} else if (split.local === "search_pages") {
			learned.push(...collectEntries(output?.results, "page_id"));
		} else if (split.local === "list_projects") {
			learned.push(...collectEntries(output?.projects, "project_id"));
		}
	}

	const { liveVerb, doneVerb } = verbsFor(split.local, call.args, targetKind);

	return {
		server: split.server,
		localTool: split.local,
		liveVerb,
		doneVerb,
		targetId,
		targetKind,
		title,
		url,
		detail: detailFor(split.local, call.args, output),
		errorMessage: extractErrorMessage(call, output),
		learned,
	};
}
