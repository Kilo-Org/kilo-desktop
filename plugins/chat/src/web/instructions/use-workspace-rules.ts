import { useQueries, useQueryClient } from "@tanstack/react-query";

import type { ComposerContext } from "../../contracts";
import { useChatConnection } from "../runtime/chat-connection";
import { fetchRules, rulesQueryKey } from "../runtime/rules-query";
import {
	readFolderRules,
	writeFolderRules,
	type FolderRules,
	type RulesFile,
} from "../runtime/workspace-rules";

/** A folder whose instruction files the chat gets. */
export interface RulesFolder {
	readonly path: string;
	readonly isPrimary: boolean;
}

/** One instruction file as the composer lists it. */
export interface InstructionFile extends RulesFile {
	/** Its path inside its folder (`AGENTS.md`, `packages/ui/AGENTS.md`). */
	readonly relativePath: string;
	readonly folder: RulesFolder;
}

export type WorkspaceRulesStatus = "pending" | "unavailable" | "error" | "ready";

export interface WorkspaceRules {
	readonly status: WorkspaceRulesStatus;
	/** Every file Kilo reports, the primary folder's first; missing ones too. */
	readonly files: readonly InstructionFile[];
	/** The files that exist, so the chat gets them. */
	readonly loaded: readonly InstructionFile[];
	/** The primary folder's `AGENTS.md` path while the folder has no instruction file at all. */
	readonly missingPrimaryTarget: string | undefined;
	/** Reads the folders' files again. */
	readonly refetch: () => void;
	/**
	 * Writes the primary folder's `AGENTS.md`, answering its path, or the path
	 * of an instruction file that appeared there meanwhile; undefined before Kilo connects.
	 */
	readonly createPrimary: ((content: string) => Promise<string>) | undefined;
}

/**
 * The folders whose instructions a chat gets: where it works (its worktree
 * in place of the primary folder) and the workspace's additional folders.
 */
export function rulesFolders({
	directory,
	workspaceFolders,
}: Pick<ComposerContext, "directory" | "workspaceFolders">): RulesFolder[] {
	const primary =
		directory ?? (workspaceFolders.find((folder) => folder.isPrimary) ?? workspaceFolders[0])?.path;
	const additional = workspaceFolders
		.filter((folder) => !folder.isPrimary && folder.path !== primary)
		.map((folder) => ({ path: folder.path, isPrimary: false }));
	return primary ? [{ path: primary, isPrimary: true }, ...additional] : additional;
}

interface FolderRead {
	readonly isPending: boolean;
	readonly isError: boolean;
	readonly data: FolderRules | null | undefined;
}

/**
 * `error` when the primary folder (where the chat works) couldn't be read,
 * even if other folders answered, so its files never silently drop out;
 * `ready` once any folder answered; `error` when every folder failed;
 * `unavailable` when the server has no `config.rules`.
 */
function rulesStatus(
	connected: boolean,
	reads: readonly FolderRead[],
	primaryIndex: number,
): WorkspaceRulesStatus {
	if (!connected || reads.some((read) => read.isPending)) return "pending";
	if (reads[primaryIndex]?.isError) return "error";
	if (reads.some((read) => read.data)) return "ready";
	if (reads.some((read) => read.isError)) return "error";
	return "unavailable";
}

const trimSeparators = (path: string) => path.replace(/[\\/]+$/u, "");

function relativeTo(folder: string, path: string): string {
	const base = trimSeparators(folder);
	for (const separator of ["/", "\\"]) {
		if (path.startsWith(`${base}${separator}`)) return path.slice(base.length + 1);
	}
	return path;
}

/** A path compared regardless of separator style and (for Windows drives) case. */
const comparable = (path: string) => {
	const slashed = path.replaceAll("\\", "/").replace(/\/+$/u, "");
	return /^[a-z]:\//iu.test(slashed) ? slashed.toLowerCase() : slashed;
};
const parentOf = (path: string) => {
	const normalized = comparable(path);
	return normalized.slice(0, normalized.lastIndexOf("/"));
};

/**
 * An existing instruction file that a new `AGENTS.md` at `target` would
 * shadow or duplicate, if any. Kilo walks up from the folder to the project
 * root and keeps the first file name it finds there (AGENTS.md, else
 * CLAUDE.md, …): a CLAUDE.md in the folder or any parent stops loading once
 * an AGENTS.md exists below it. Only a parent folder's AGENTS.md stays loaded
 * alongside a new one, so it's the one existing file that still allows Create.
 */
function activeProjectFile(rules: FolderRules): RulesFile | undefined {
	const folder = parentOf(rules.target);
	return rules.files.find(
		(file) => file.exists && (file.name !== "AGENTS.md" || parentOf(file.path) === folder),
	);
}

function filesOf(folder: RulesFolder, rules: FolderRules | undefined): InstructionFile[] {
	return (rules?.files ?? []).map((file) => ({
		...file,
		relativePath: relativeTo(folder.path, file.path),
		folder,
	}));
}

/**
 * The instruction files (AGENTS.md) Kilo loads for a chat's folders, read
 * from the server's `config.rules` — never from the disk directly — and
 * cached per folder until `refetch`. `unavailable` when the server has no
 * route (older Kilo builds), `error` when a read failed for another reason.
 */
export function useWorkspaceRules(folders: readonly RulesFolder[]): WorkspaceRules {
	const { connection } = useChatConnection();
	const queryClient = useQueryClient();
	const results = useQueries({
		queries: folders.map((folder) => ({
			queryKey: rulesQueryKey(connection, folder.path),
			queryFn: () => (connection ? fetchRules(connection, folder.path) : null),
			enabled: connection !== undefined,
			staleTime: Number.POSITIVE_INFINITY,
			refetchOnWindowFocus: false,
		})),
	});
	const files = folders.flatMap((folder, index) =>
		filesOf(folder, results[index]?.data ?? undefined),
	);
	const primaryIndex = folders.findIndex((folder) => folder.isPrimary);
	const status = rulesStatus(connection !== undefined, results, primaryIndex);
	const primary = folders[primaryIndex];
	const primaryRules = results[primaryIndex]?.data ?? undefined;
	const missingPrimaryTarget =
		primaryRules && !activeProjectFile(primaryRules) ? primaryRules.target : undefined;

	const refetch = () => {
		for (const result of results) void result.refetch();
	};
	const createPrimary =
		connection && primary
			? async (content: string) => {
					// Re-read before writing so a file created since the cached read (AGENTS.md
					// or another file Kilo loads instead) is opened rather than shadowed or
					// replaced. This narrows the race but can't close it: `config.rules`'s
					// write is an unconditional put with no exclusive-create precondition, so
					// a file created between this read and the write is still overwritten.
					const key = rulesQueryKey(connection, primary.path);
					const settle = async (rules: FolderRules, path: string) => {
						await queryClient.cancelQueries({ queryKey: key });
						queryClient.setQueryData(key, rules);
						return path;
					};
					const current = await readFolderRules(connection, primary.path);
					const existing = current && activeProjectFile(current);
					if (current && existing) return settle(current, existing.path);
					const written = await writeFolderRules(connection, primary.path, content);
					return settle(written, written.target);
				}
			: undefined;

	return {
		status,
		files,
		loaded: files.filter((file) => file.exists),
		missingPrimaryTarget,
		refetch,
		createPrimary,
	};
}
