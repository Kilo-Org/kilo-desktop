import { useQueries, useQueryClient } from "@tanstack/react-query";

import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import type { ComposerContext } from "../../contracts";
import { useChatConnection } from "../runtime/chat-connection";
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

export type WorkspaceRulesStatus = "pending" | "unavailable" | "ready";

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

const rulesQueryKey = (connection: ServerConnection | undefined, directory: string) => [
	"kilo.chat",
	"config.rules",
	connection?.baseUrl,
	directory,
];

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
 * cached per folder until `refetch`. `unavailable` when the server can't say
 * for any folder (older Kilo builds).
 */
export function useWorkspaceRules(folders: readonly RulesFolder[]): WorkspaceRules {
	const { connection } = useChatConnection();
	const queryClient = useQueryClient();
	const results = useQueries({
		queries: folders.map((folder) => ({
			queryKey: rulesQueryKey(connection, folder.path),
			queryFn: () => readFolderRules(connection!, folder.path).then((rules) => rules ?? null),
			enabled: connection !== undefined,
			staleTime: Number.POSITIVE_INFINITY,
			refetchOnWindowFocus: false,
		})),
	});
	const pending = connection === undefined || results.some((result) => result.isPending);
	const files = folders.flatMap((folder, index) =>
		filesOf(folder, results[index]?.data ?? undefined),
	);
	const anyAnswered = results.some((result) => result.data);
	const status: WorkspaceRulesStatus = pending ? "pending" : anyAnswered ? "ready" : "unavailable";
	const primaryIndex = folders.findIndex((folder) => folder.isPrimary);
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
					const written = await writeFolderRules(connection, primary.path, content);
					queryClient.setQueryData(rulesQueryKey(connection, primary.path), written);
					return written.target;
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
