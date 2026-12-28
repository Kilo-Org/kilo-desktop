import type { DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import { Chats, defineTool, Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import {
	isAgentStartedChat,
	OPEN_WORK_SESSION_TOOL_ID,
	openWorkSessionInput,
	Panes,
	resolvePathInFolders,
	workSessionFolders,
	WorkSessions,
	Workspaces,
	type NewSessionPane,
	type OpenWorkSessionInput,
	type OpenWorkSessionPane,
	type OpenWorkSessionResult,
	type WorkSession,
	type WorkSessionFolder,
	type WorkSessionIsolation,
} from "../../contracts/model";
import { PaneKind } from "../../contracts/ui/pane-kind";
import { fileInFolder } from "../workspaces/file-in-folder";

/** Lower than kilo.chat's cap on agent tabs: each work session may make a worktree. */
export const MAX_OPEN_WORK_SESSIONS_PER_CALLER = 3;

const NO_CALLER_SESSION =
	"Opening a session requires an originating Kilo chat session; visual focus is never used to pick the workspace.";
const UNKNOWN_CALLER = "The originating Kilo chat session is not yet available to open sessions.";
const UNAVAILABLE = "Sessions are unavailable right now.";
const CANCELLED = "Opening the session was cancelled.";
const SUBAGENT_DENIED =
	"Subagents cannot open sessions. Return your findings to the parent agent instead.";
const AGENT_STARTED_DENIED = "An agent started by another agent cannot open sessions.";
const LIMIT_EXCEEDED = `A chat can have at most ${MAX_OPEN_WORK_SESSIONS_PER_CALLER} open sessions it created. Ask the user to archive or delete one first.`;

const DESCRIPTION =
	"Open a new session (its own set of tabs) in the calling chat's workspace, holding any mix of " +
	"terminal, browser, files, notebook and blank agent tabs, or none. In a Git repository it gets a " +
	"new worktree by default, cut from the default branch: the calling chat's branch and uncommitted " +
	'changes are NOT in it, so pass baseBranch or isolation "local" when they are needed. Terminals ' +
	"open without running anything. No agent starts working in it: to hand work to one, call " +
	"desktop_chat_start_agent with the returned workSessionId. Use this only when the user asks for a " +
	"separate session; to add a tab to this session, use the tools that open tabs.";

type WorkSessionsHandle = DomainObjectHandle<typeof WorkSessions>;

/**
 * `open_work_session`: `WorkSessions.create` for an agent, in the calling
 * chat's workspace. The caller is trusted context, never visual focus.
 *
 * - Only agents have these rules: subagents and agent-started chats can't open
 *   work sessions, and a chat has a limit. It counts saved work sessions
 *   (`createdByChatId`), plus those being created, so neither a restart nor
 *   concurrent calls get past it.
 * - The agent's loose input is read here: pane kinds by their short name, file
 *   paths in the caller's folders (its worktree, when it has one), and a new
 *   worktree by default in a repository.
 * - A cancelled call removes the work session it created.
 */
export function activateAgentTools(sdk: PluginSdk): void {
	const creating = new Map<string, number>();

	function requireCaller(context: ToolCallContext, workSessions: WorkSessionsHandle) {
		const { chatId, workSessionId } = context;
		if (!chatId || !workSessionId) throw new Error(NO_CALLER_SESSION);
		const list = workSessions.getState().workSessions;
		const chat = sdk.domainObjects.get(Chats)?.getState().chats[chatId];
		const workSession = list.find(({ id }) => id === workSessionId);
		if (!chat || !workSession) throw new Error(UNKNOWN_CALLER);
		if (chat.parentId !== null) throw new Error(SUBAGENT_DENIED);
		if (isAgentStartedChat(list, chatId)) throw new Error(AGENT_STARTED_DENIED);
		return { chatId, workSession };
	}

	/** Runs `create` while holding one of the caller's places. */
	async function withinLimit(
		chatId: string,
		workSessions: WorkSessionsHandle,
		create: () => Promise<WorkSession>,
	): Promise<WorkSession> {
		const open = workSessions
			.getState()
			.workSessions.filter((entry) => entry.createdByChatId === chatId && !entry.archived).length;
		const pending = creating.get(chatId) ?? 0;
		if (open + pending >= MAX_OPEN_WORK_SESSIONS_PER_CALLER) throw new Error(LIMIT_EXCEEDED);
		creating.set(chatId, pending + 1);
		try {
			return await create();
		} finally {
			const left = (creating.get(chatId) ?? 1) - 1;
			if (left > 0) creating.set(chatId, left);
			else creating.delete(chatId);
		}
	}

	/** The contribution key of a pane kind the agent may name shortly (`terminal`). */
	function paneKindKey(requested: string): string {
		const keys = sdk.extensions.list(PaneKind).map(({ key }): string => key);
		return (
			keys.find((key) => key === requested) ??
			keys.find((key) => key.endsWith(`/${requested}`)) ??
			requested
		);
	}

	/** Places a file the agent sees in the caller's folders in the workspace's. */
	async function readFilePane(
		requested: string,
		folders: readonly WorkSessionFolder[],
		workspaceId: string | null,
	): Promise<NewSessionPane> {
		const resolved = resolvePathInFolders(folders, requested);
		if (!resolved) throw new Error(`"${requested}" is outside the workspace's folders.`);
		const { workspaceDirectory: folder, relativePath: path } = resolved;
		if (!(await fileInFolder(sdk.domainObjects, folder, path))) {
			throw new Error(`File not found (or not a file): "${requested}".`);
		}
		const isPrimary = folders.some((entry) => entry.path === folder && entry.isPrimary);
		return { file: isPrimary && primaryPath(workspaceId) ? { path } : { folder, path } };
	}

	async function readPane(
		pane: OpenWorkSessionPane,
		folders: readonly WorkSessionFolder[],
		workspaceId: string | null,
	): Promise<NewSessionPane> {
		if ("kind" in pane) return { kind: paneKindKey(pane.kind) };
		if ("url" in pane) return pane;
		return readFilePane(pane.file, folders, workspaceId);
	}

	async function chooseIsolation(
		{ isolation, baseBranch }: OpenWorkSessionInput,
		workspaceId: string | null,
		workSessions: WorkSessionsHandle,
	): Promise<WorkSessionIsolation> {
		if (isolation === "local") {
			if (baseBranch) throw new Error("A base branch needs a new worktree, not local isolation.");
			return { kind: "local" };
		}
		if (isolation === undefined && baseBranch === undefined) {
			const options = workspaceId
				? await workSessions.methods.isolationOptions({ workspaceId })
				: null;
			if (!options?.branches.length) return { kind: "local" };
		}
		return { kind: "new-copy", ...(baseBranch ? { baseBranch } : {}) };
	}

	function foldersOf(workspaceId: string | null): readonly WorkSessionFolder[] {
		const workspaces = sdk.domainObjects.get(Workspaces)?.getState().workspaces ?? [];
		return workspaces.find(({ id }) => id === workspaceId)?.folders ?? [];
	}
	function primaryPath(workspaceId: string | null): string | null {
		return foldersOf(workspaceId).find(({ isPrimary }) => isPrimary)?.path ?? null;
	}

	async function discard(workSessions: WorkSessionsHandle, workSession: WorkSession) {
		const warn = (error: unknown) =>
			sdk.logger.warn(`Could not remove session ${workSession.id} after a cancelled call`, error);
		await workSessions.methods
			.remove({ id: workSession.id, removeCopy: workSession.copyCreated === true })
			.then(({ copyError }) => (copyError ? warn(copyError) : undefined), warn);
	}

	async function run(
		input: OpenWorkSessionInput,
		context: ToolCallContext,
	): Promise<OpenWorkSessionResult> {
		const workSessions = sdk.domainObjects.get(WorkSessions);
		const panes = sdk.domainObjects.get(Panes);
		if (!workSessions || !panes) throw new Error(UNAVAILABLE);
		const { chatId, workSession: caller } = requireCaller(context, workSessions);
		const { workspaceId } = caller;

		const workSession = await withinLimit(chatId, workSessions, async () => {
			const folders = workSessionFolders(foldersOf(workspaceId), caller.directory);
			const [newPanes, isolation] = await Promise.all([
				Promise.all((input.panes ?? []).map((pane) => readPane(pane, folders, workspaceId))),
				chooseIsolation(input, workspaceId, workSessions),
			]);
			context.signal.throwIfAborted();
			const created = await workSessions.methods
				.create({
					workspaceId,
					isolation,
					createdByChatId: chatId,
					panes: newPanes,
					...(input.title ? { title: input.title } : {}),
				})
				.catch((error: unknown) => {
					throw context.signal.aborted ? new Error(CANCELLED, { cause: error }) : error;
				});
			if (context.signal.aborted) {
				await discard(workSessions, created);
				throw new Error(CANCELLED);
			}
			return created;
		});

		if (input.show) await workSessions.methods.requestOpen({ id: workSession.id });
		const opened = panes.getState().byWorkSession[workSession.id]?.panes ?? [];
		return {
			workSessionId: workSession.id,
			title: workSession.title,
			isolation: workSession.isolation === "new-copy" ? "new-worktree" : "local",
			directory: workSession.directory ?? primaryPath(workspaceId),
			branch: workSession.branch,
			panes: opened.map(({ id, kind, title }) => ({ paneId: id, kind, title })),
			shown: input.show === true,
		};
	}

	sdk.extensions.implement(
		Tool,
		OPEN_WORK_SESSION_TOOL_ID,
		defineTool({ description: DESCRIPTION, input: openWorkSessionInput, run }),
	);
}
