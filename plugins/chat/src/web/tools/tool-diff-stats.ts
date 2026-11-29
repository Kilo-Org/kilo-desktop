import { parseDiffFromFile, type FileDiffMetadata } from "@pierre/diffs";

import type { FileDiffInfo, SessionMessageAssistantTool } from "@kilocode/client";

import { kiloToolMetadata } from "./kilo-tool";
import { getPatchInfo, str } from "./tool-ui-shared";

/**
 * Pure diff-stat extraction for file-mutation tool calls (edit, write,
 * patch). Kept free of React and activity-row imports so activity-group
 * can aggregate counts on the group trigger without an import cycle.
 */

const FILE_PATH_KEYS = ["path", "filePath", "file_path", "file"] as const;

export const getToolFilePath = (args: Record<string, unknown> | undefined): string => {
	if (!args) return "";
	for (const key of FILE_PATH_KEYS) {
		const value = str(args[key]);
		if (value) return value;
	}
	return "";
};

const isFileDiffInfo = (value: unknown): value is FileDiffInfo =>
	!!value &&
	typeof value === "object" &&
	typeof (value as FileDiffInfo).file === "string" &&
	typeof (value as FileDiffInfo).patch === "string";

/** The file diffs a settled edit or patch call reports (`metadata.files`). */
export const toolFileDiffs = (
	tool: SessionMessageAssistantTool | undefined,
): readonly FileDiffInfo[] => {
	const files = kiloToolMetadata(tool)?.files;
	return Array.isArray(files) ? files.filter(isFileDiffInfo) : [];
};

/** The backend's unified diff for a tool call: its file patches joined. */
export const toolUnifiedDiff = (
	tool: SessionMessageAssistantTool | undefined,
): string | undefined => {
	const patches = toolFileDiffs(tool)
		.map((file) => file.patch)
		.filter((patch) => patch.length > 0);
	return patches.length > 0 ? patches.join("\n") : undefined;
};

export type FileDiffStats = { added: number; removed: number };

/** Sum line-level additions/deletions across parsed file diffs. */
export const sumFileDiffStats = (fileDiffs: readonly FileDiffMetadata[]): FileDiffStats | null => {
	if (fileDiffs.length === 0) return null;
	let added = 0;
	let removed = 0;
	for (const fileDiff of fileDiffs) {
		for (const hunk of fileDiff.hunks) {
			added += hunk.additionLines;
			removed += hunk.deletionLines;
		}
	}
	return { added, removed };
};

const EDIT_OLD_KEYS = ["oldString", "old_string", "oldText", "old_text"] as const;
const EDIT_NEW_KEYS = ["newString", "new_string", "newText", "new_text"] as const;
const WRITE_CONTENT_KEYS = ["content", "contents"] as const;

const firstStringArg = (
	args: Record<string, unknown> | undefined,
	keys: readonly string[],
): string | undefined => {
	if (!args) return undefined;
	for (const key of keys) {
		const value = args[key];
		if (typeof value === "string") return value;
	}
	return undefined;
};

export const getEditOldString = (args: Record<string, unknown> | undefined): string =>
	firstStringArg(args, EDIT_OLD_KEYS) ?? "";

export const getEditNewString = (args: Record<string, unknown> | undefined): string =>
	firstStringArg(args, EDIT_NEW_KEYS) ?? "";

export const hasEditStringArgs = (args: Record<string, unknown> | undefined): boolean =>
	firstStringArg(args, EDIT_OLD_KEYS) !== undefined ||
	firstStringArg(args, EDIT_NEW_KEYS) !== undefined;

export const getWriteContent = (args: Record<string, unknown> | undefined): string => {
	if (!args) return "";
	for (const key of WRITE_CONTENT_KEYS) {
		const value = str(args[key]);
		if (value) return value;
	}
	return "";
};

const toolDiffStatsCache = new WeakMap<
	SessionMessageAssistantTool,
	{ readonly state: SessionMessageAssistantTool["state"]; readonly stats: FileDiffStats | null }
>();

/** Line-change stats for a settled v2 tool call; null while it runs or for non-mutation tools. */
export const getToolDiffStats = (tool: SessionMessageAssistantTool): FileDiffStats | null => {
	if (tool.state.status === "streaming" || tool.state.status === "running") return null;
	const cached = toolDiffStatsCache.get(tool);
	if (cached && cached.state === tool.state) return cached.stats;
	const input = tool.state.input;
	const stats = diffStatsFor(tool.name, input, () => {
		const files = kiloToolMetadata(tool)?.files;
		return Array.isArray(files) ? files.filter(isFileDiffInfo) : [];
	});
	toolDiffStatsCache.set(tool, { state: tool.state, stats });
	return stats;
};

/** Number of lines in non-empty text (matches unified-diff line counting). */
function countLines(text: string): number {
	if (text.length === 0) return 0;
	let lines = 0;
	let index = 0;
	while (index < text.length) {
		const nl = text.indexOf("\n", index);
		lines += 1;
		if (nl === -1) break;
		index = nl + 1;
	}
	return lines;
}

/**
 * Computes line-level diff stats between two strings by stripping identical
 * leading and trailing lines first, falling back to `parseDiffFromFile` only
 * for multi-line changed middles.
 */
function editDiffStats(oldText: string, newText: string): FileDiffStats | null {
	if (oldText === newText) return { added: 0, removed: 0 };

	// Strip identical leading lines.
	const minLen = Math.min(oldText.length, newText.length);
	let prefix = 0;
	let lineStart = 0;
	while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
		if (oldText.charCodeAt(prefix) === 10) lineStart = prefix + 1;
		prefix += 1;
	}
	// If one string is an exact prefix of the other and ends on a newline, the whole prefix matched.
	if (prefix === minLen && (prefix === 0 || oldText.charCodeAt(prefix - 1) === 10)) {
		lineStart = prefix;
	}

	// Strip identical trailing lines without overlapping `lineStart`.
	let oldEnd = oldText.length;
	let newEnd = newText.length;
	let suffixOld = oldEnd;
	let suffixNew = newEnd;
	while (
		suffixOld > lineStart &&
		suffixNew > lineStart &&
		oldText.charCodeAt(suffixOld - 1) === newText.charCodeAt(suffixNew - 1)
	) {
		suffixOld -= 1;
		suffixNew -= 1;
		if (
			(suffixOld === lineStart || oldText.charCodeAt(suffixOld - 1) === 10) &&
			(suffixNew === lineStart || newText.charCodeAt(suffixNew - 1) === 10)
		) {
			oldEnd = suffixOld;
			newEnd = suffixNew;
		}
	}

	const oldSlice = oldText.slice(lineStart, oldEnd);
	const newSlice = newText.slice(lineStart, newEnd);
	if (oldSlice.length === 0) return { added: countLines(newSlice), removed: 0 };
	if (newSlice.length === 0) return { added: 0, removed: countLines(oldSlice) };

	const oldLines = countLines(oldSlice);
	const newLines = countLines(newSlice);
	if (oldLines === 1 && newLines === 1) return { added: 1, removed: 1 };

	return sumFileDiffStats([
		parseDiffFromFile({ name: "edit", contents: oldSlice }, { name: "edit", contents: newSlice }),
	]);
}

function diffStatsFor(
	name: string,
	args: Record<string, unknown> | undefined,
	fileDiffs: () => readonly FileDiffInfo[],
): FileDiffStats | null {
	const toolName = name.toLowerCase();
	const isPatch = toolName === "patch";
	const isEdit = toolName === "edit" || toolName === "notebook_edit";
	const isWrite = toolName === "write";
	if (!isPatch && !isEdit && !isWrite) return null;

	const files = fileDiffs();
	if (files.length > 0) {
		return {
			added: files.reduce((sum, file) => sum + file.additions, 0),
			removed: files.reduce((sum, file) => sum + file.deletions, 0),
		};
	}

	if (isPatch) {
		const patchText = str(args?.patchText);
		if (!patchText) return null;
		const { added, removed } = getPatchInfo(patchText);
		return added > 0 || removed > 0 ? { added, removed } : null;
	}

	if (isWrite) {
		const content = getWriteContent(args);
		if (!content) return null;
		return { added: countLines(content), removed: 0 };
	}

	const oldString = firstStringArg(args, EDIT_OLD_KEYS);
	const newString = firstStringArg(args, EDIT_NEW_KEYS);
	if (oldString === undefined && newString === undefined) return null;
	return editDiffStats(oldString ?? "", newString ?? "");
}
