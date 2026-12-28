import { stat } from "node:fs/promises";
import path from "node:path";

import type { DomainObjectHandle, EntityRef, PluginSdk } from "@kilo-desktop/kernel";
import { Chats, defineTool, Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import {
	FileEntity,
	isAgentStartedChat,
	OPEN_WORK_SESSION_TOOL_ID,
	openWorkSessionInput,
	Panes,
	resolvePathInFolders,
	UrlEntity,
	workSessionFolders,
	WorkSessions,
	Workspaces,
	type OpenWorkSessionInput,
	type OpenWorkSessionPane,
	type OpenWorkSessionResult,
	type Pane,
	type WorkSession,
	type WorkSessionFolder,
	type WorkSessionIsolation,
} from "../../contracts/model";
import { openerFor } from "../../contracts/model/openers";
import { PaneKind } from "../../contracts/ui/pane-kind";
import { isPathWithin } from "../workspaces/authorize";

/** Lower than kilo.chat's cap on agent tabs: each work session may make a worktree. */
export const MAX_OPEN_WORK_SESSIONS_PER_CALLER = 3;

const NO_CALLER_SESSION =
	"Opening a session requires an originating Kilo chat session; visual focus is never used to pick the workspace.";
const UNKNOWN_CALLER = "The originating Kilo chat session is not yet available to open sessions.";
const UNAVAILABLE = "Sessions are unavailable right now.";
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

/** A pane checked before the work session exists; a file is placed once its folder is known. */
type PlannedPane =
	| { readonly type: "kind"; readonly kind: string }
	| { readonly type: "url"; readonly url: string }
	| { readonly type: "file"; readonly folder: WorkSessionFolder; readonly relativePath: string };

async function isFile(target: string): Promise<boolean> {
	return stat(target).then(
		(stats) => stats.isFile(),
		() => false,
	);
}

const inFolder = (folder: string, relativePath: string) =>
	path.join(folder, ...relativePath.split("/"));

/**
 * `open_work_session`: a new work session in the calling chat's workspace,
 * with panes in it. The caller is trusted context, never visual focus.
 *
 * - Everything that can be refused is refused before anything is created: the
 *   caller (subagents and agent-started chats can't open work sessions), the
 *   caller's limit, and each pane. The limit counts saved work sessions
 *   (`createdByChatId`), plus those being created, so neither a restart nor
 *   concurrent calls get past it.
 * - Files are resolved in the caller's folders and opened in the new work
 *   session's, so a new worktree shows its own copy.
 * - Whatever fails after creation, or a cancelled call, removes the work
 *   session again with the worktree made for it.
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

	function planKind(requested: string): PlannedPane {
		const kinds = sdk.extensions.list(PaneKind);
		const kind =
			kinds.find(({ key }) => key === requested) ??
			kinds.find(({ key }) => key.endsWith(`/${requested}`));
		if (!kind) {
			const available = kinds
				.filter(({ metadata }) => metadata.launch.newSession)
				.map(({ key }) => key);
			throw new Error(`There is no "${requested}" tab. Available: ${available.join(", ")}.`);
		}
		const { title, launch, availableWhen, unavailableHint } = kind.metadata;
		if (!launch.newSession) throw new Error(`A new session can't start with a ${title} tab.`);
		if (availableWhen && !sdk.context.evaluate(availableWhen)) {
			throw new Error(unavailableHint ?? `The ${title} tab is unavailable right now.`);
		}
		return { type: "kind", kind: kind.key };
	}

	function planUrl(requested: string): PlannedPane {
		const url = URL.canParse(requested) ? new URL(requested) : undefined;
		if (url?.protocol !== "http:" && url?.protocol !== "https:") {
			throw new Error(`"${requested}" is not a full HTTP or HTTPS URL.`);
		}
		if (!openerFor(sdk, { type: UrlEntity.id, id: url.href })) {
			throw new Error("No tab opens web pages.");
		}
		return { type: "url", url: url.href };
	}

	/** The path with symlinks resolved, when it is in a workspace folder. */
	async function authorizedPath(target: string): Promise<string | undefined> {
		const authorized = await sdk.domainObjects
			.get(Workspaces)
			?.methods.authorize({ path: target, rule: "inside" });
		return authorized?.allowed ? authorized.path : undefined;
	}

	/**
	 * A workspace folder isn't enough: a symlink may lead into another
	 * workspace, or from a worktree back into the checkout it was made from.
	 */
	async function requireInsideFolder(file: string, folder: string): Promise<void> {
		const [target, root] = await Promise.all([authorizedPath(file), authorizedPath(folder)]);
		if (!target || !root || !isPathWithin(target, root)) {
			throw new Error(`"${file}" is outside the folder "${folder}".`);
		}
	}

	async function planFile(
		requested: string,
		folders: readonly WorkSessionFolder[],
	): Promise<PlannedPane> {
		const resolved = resolvePathInFolders(folders, requested);
		if (!resolved) throw new Error(`"${requested}" is outside the workspace's folders.`);
		const { workspaceDirectory, relativePath } = resolved;
		const file = inFolder(workspaceDirectory, relativePath);
		await requireInsideFolder(file, workspaceDirectory);
		if (!(await isFile(file))) throw new Error(`File not found (or not a file): "${requested}".`);
		if (!openerFor(sdk, { type: FileEntity.id, id: file })) throw new Error("No tab opens files.");
		const folder = folders.find((candidate) => candidate.path === workspaceDirectory)!;
		return { type: "file", folder, relativePath };
	}

	function planPane(
		pane: OpenWorkSessionPane,
		folders: readonly WorkSessionFolder[],
	): PlannedPane | Promise<PlannedPane> {
		if ("kind" in pane) return planKind(pane.kind);
		if ("url" in pane) return planUrl(pane.url);
		return planFile(pane.file, folders);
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

	/** The planned file in the new work session's own folder. */
	async function fileInSession(
		workSession: WorkSession,
		{ folder, relativePath }: Extract<PlannedPane, { type: "file" }>,
	): Promise<string> {
		const root = folder.isPrimary
			? (workSession.directory ?? primaryPath(workSession.workspaceId) ?? folder.path)
			: folder.path;
		const file = inFolder(root, relativePath);
		await requireInsideFolder(file, root);
		if (!(await isFile(file))) {
			throw new Error(
				`"${relativePath}" is not in the new session's folder. A new worktree has only committed files of its base branch.`,
			);
		}
		return file;
	}

	async function openPane(
		panes: DomainObjectHandle<typeof Panes>,
		workSession: WorkSession,
		planned: PlannedPane,
		activate: boolean,
	): Promise<Pane> {
		const target = { workSessionId: workSession.id, activate };
		if (planned.type === "kind") return panes.methods.open({ ...target, kind: planned.kind });
		const ref: EntityRef =
			planned.type === "url"
				? { type: UrlEntity.id, id: planned.url }
				: { type: FileEntity.id, id: await fileInSession(workSession, planned) };
		const pane = await panes.methods.openObject({ ...target, ref });
		if (!pane) throw new Error(`No tab opens "${ref.id}".`);
		return pane;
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
			sdk.logger.warn(`Could not remove session ${workSession.id} after a failed open`, error);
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
			const [planned, isolation] = await Promise.all([
				Promise.all((input.panes ?? []).map(async (pane) => planPane(pane, folders))),
				chooseIsolation(input, workspaceId, workSessions),
			]);
			context.signal.throwIfAborted();
			const created = await workSessions.methods.create({
				workspaceId,
				isolation,
				createdByChatId: chatId,
				...(input.title ? { title: input.title } : {}),
			});
			const throwIfCancelled = () => {
				if (context.signal.aborted) throw new Error("Opening the session was cancelled.");
			};
			try {
				for (const [index, pane] of planned.entries()) {
					throwIfCancelled();
					// In order: tabs show in the order they open.
					// react-doctor-disable-next-line react-doctor/async-await-in-loop
					await openPane(panes, created, pane, index === 0);
				}
				throwIfCancelled();
			} catch (error) {
				await discard(workSessions, created);
				throw error;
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
