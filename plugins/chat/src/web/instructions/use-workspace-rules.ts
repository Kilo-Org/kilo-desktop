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
	/** The primary folder's `AGENTS.md` path while it doesn't exist yet. */
	readonly missingPrimaryTarget: string | undefined;
	/** Reads the folders' files again. */
	readonly refetch: () => void;
	/** Writes the primary folder's `AGENTS.md`, answering its path; undefined before Kilo connects. */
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
	const primaryTargetExists = primaryRules?.files.some(
		(file) => file.path === primaryRules.target && file.exists,
	);
	const missingPrimaryTarget =
		primaryRules && !primaryTargetExists ? primaryRules.target : undefined;

	const refetch = () => {
		for (const result of results) void result.refetch();
	};
	const createPrimary =
		connection && primary
			? async (content: string) => {
					// Re-read before writing: a file created since the cached read must not be
					// replaced with the starter template.
					const key = rulesQueryKey(connection, primary.path);
					const settle = async (rules: FolderRules) => {
						await queryClient.cancelQueries({ queryKey: key });
						queryClient.setQueryData(key, rules);
						return rules.target;
					};
					const current = await readFolderRules(connection, primary.path);
					if (current?.files.some((file) => file.path === current.target && file.exists)) {
						return settle(current);
					}
					return settle(await writeFolderRules(connection, primary.path, content));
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
