import { randomUUID } from "node:crypto";

import {
	KernelError,
	KernelWindows,
	type DomainObjectContext,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import {
	defaultWorkSessionTitle,
	isOrphanedCopySession,
	workSessionFolders,
	WorkSessions,
	Workspaces,
	type WorkSession,
} from "../../contracts/model";
import { WORK_SESSIONS_PLUGIN_ID } from "../../contracts";
import type { SqliteLoader } from "../origin-database";
import { workSessionsStore } from "../storage/stores";
import { followChats } from "./chats";
import {
	discardPlacement,
	followVcs,
	isolationOptions,
	placeWorkSession,
	linkAgentManager,
	removeWorkSessionCopy,
	restoreWorkSessionCopy,
} from "./isolation";
import { NewSessionPanes } from "./new-session-panes";
import { importOriginWorkSessions, reopenOriginArchives } from "./origin";
import { readStoredWorkSessions, WorkSessionRegistry } from "./registry";

export interface WorkSessionsOptions {
	readonly createId?: () => string;
	readonly now?: () => number;
	/** Origin's kilo-ui database, imported once. */
	readonly originDatabase?: string;
	/** Loads better-sqlite3 for that import. */
	readonly loadSqlite?: SqliteLoader;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A closed window shows nothing. */
function forgetClosedWindows(ctx: DomainObjectContext<typeof WorkSessions>): void {
	let stop: (() => void) | undefined;
	ctx.onDispose(() => stop?.());
	ctx.domainObjects.track(KernelWindows, {
		added: (windows) => {
			stop = windows.on("closed", ({ windowId }) => {
				const { [windowId]: closed, ...onScreen } = ctx.state.onScreen;
				if (closed) ctx.setState({ ...ctx.state, onScreen });
			});
		},
		removed: () => stop?.(),
	});
}

/**
 * Work sessions in main, persisted as one kv value (`WorkSessionRegistry`).
 * Their chats come from kilo.core's chat stamps (`followChats`); renames,
 * branch renames and deletes reach the chats too, best effort — the work
 * session changes even when the server can't be reached. Origin's work
 * sessions are imported once before any chat is applied, so chats adopted
 * meanwhile fold back into origin's.
 *
 * Isolation is chosen at creation: the `vcs` contribution creates or
 * resolves the work session's copy in its workspace's primary folder before
 * the work session exists, and a work session placed this way keeps its
 * directory and branch whatever its chats report. Its first chat is linked
 * for the VS Code Agent Manager. Deleting with `removeCopy` removes a copy no
 * other work session shares, after kilo.core releases the directory's Kilo
 * instance. A copy removed from disk while its work session stays
 * (kilo.git's automatic cleanup) is recreated by `restoreCopy`, which
 * whatever runs in the folder calls first; callers that overlap share one
 * restore, and a removal waits for it. `hasVcs` follows the `vcs` point. Panes
 * asked for at creation are checked before the copy is made and their files
 * before the work session exists (`NewSessionPanes`), so only a pane failing
 * to open removes it again.
 */
export function activateWorkSessions(sdk: PluginSdk, options: WorkSessionsOptions = {}): void {
	const createId = options.createId ?? (() => `wses_${randomUUID()}`);
	const now = options.now ?? Date.now;
	const store = workSessionsStore(sdk);
	const initial = readStoredWorkSessions(store.snapshot().workSessions, (message) =>
		sdk.logger.warn(message),
	);

	let wsCtx: DomainObjectContext<typeof WorkSessions> | undefined;
	const provider = sdk.domainObjects.provide(WorkSessions, (ctx) => {
		wsCtx = ctx;
		return {
			initialState: { workSessions: initial.workSessions, onScreen: {} },
			methods: {
				create: async ({ workspaceId, title, isolation, createdByChatId, panes = [] }) => {
					const newPanes = new NewSessionPanes(ctx, workspaceId ?? null, panes);
					const inCopy = isolation !== undefined && isolation.kind !== "local";
					let readyPanes = inCopy ? [] : await newPanes.place(undefined);
					const placement = await placeWorkSession(ctx, workspaceId ?? null, isolation);
					if (inCopy) {
						try {
							readyPanes = await newPanes.place(placement?.directory);
						} catch (error) {
							if (placement) await discardPlacement(ctx, placement);
							throw error;
						}
					}
					const timestamp = now();
					const trimmed = title?.trim();
					const workSession: WorkSession = {
						id: createId(),
						title: trimmed || defaultWorkSessionTitle(timestamp),
						titleSource: trimmed ? "user" : "default",
						pinned: false,
						archived: false,
						archiveChangedAt: timestamp,
						workspaceId: workspaceId ?? null,
						branch: placement?.branch ?? null,
						directory: placement?.directory ?? null,
						chatIds: [],
						createdAt: timestamp,
						updatedAt: timestamp,
						...(placement ? { isolation: placement.isolation } : {}),
						...(placement?.baseRef ? { baseRef: placement.baseRef } : {}),
						...(placement?.created ? { copyCreated: true } : {}),
						...(createdByChatId ? { createdByChatId } : {}),
					};
					try {
						registry.add(workSession);
					} catch (error) {
						if (placement) await discardPlacement(ctx, placement);
						throw new KernelError("INTERNAL", `Could not save the session: ${errorText(error)}`);
					}
					try {
						await newPanes.open(workSession.id, readyPanes);
					} catch (error) {
						await discardWorkSession(workSession);
						throw error;
					}
					return workSession;
				},
				createChat: async ({ id, agent, model, title, startedByChatId }) => {
					const found = requireWorkSession(id);
					const handle = chats.current();
					if (!handle) {
						throw new KernelError("UNAVAILABLE", "Chats are unavailable — Kilo is not running.");
					}
					const workSession = found.branch ? await withCopy(id) : found;
					const folders = workspaceFolders(workSession.workspaceId);
					const primary = folders.find((folder) => folder.isPrimary)?.path;
					const directory = workSession.directory ?? primary;
					const chat = await handle.methods.create({
						workSessionId: workSession.id,
						...(directory ? { directory } : {}),
						...(workSession.workspaceId ? { workspaceId: workSession.workspaceId } : {}),
						...(folders.length > 0
							? { workspaceFolders: workSessionFolders(folders, workSession.directory) }
							: {}),
						...(workSession.branch ? { worktreeBranch: workSession.branch } : {}),
						...(agent ? { agent } : {}),
						...(model ? { model } : {}),
						...(title ? { title } : {}),
					});
					if (startedByChatId) await recordAgentStarted(id, chat.id, startedByChatId);
					chats.apply(chat);
					return chat;
				},
				requestOpen: ({ id }) => {
					provider.emit("open-requested", { workSessionId: requireWorkSession(id).id });
				},
				reportOnScreen: (shown, { pluginId, windowId }) => {
					if (pluginId !== WORK_SESSIONS_PLUGIN_ID || !windowId) {
						throw new KernelError(
							"PERMISSION_DENIED",
							"Only kilo.work-sessions' windows say what they show.",
						);
					}
					ctx.setState({ ...ctx.state, onScreen: { ...ctx.state.onScreen, [windowId]: shown } });
				},
				forkChat: async ({ id, chatId, messageId }) => {
					const workSession = requireWorkSession(id);
					if (!workSession.chatIds.includes(chatId)) {
						throw new KernelError("NOT_FOUND", "The chat isn't in this session.");
					}
					const handle = chats.current();
					if (!handle) {
						throw new KernelError("UNAVAILABLE", "Chats are unavailable — Kilo is not running.");
					}
					const { agentStartedChats } = workSession.branch ? await withCopy(id) : workSession;
					const startedByChatId = agentStartedChats?.[chatId];
					const chat = await handle.methods.fork({ id: chatId, messageId });
					if (startedByChatId) await recordAgentStarted(id, chat.id, startedByChatId);
					chats.apply(chat);
					return chat;
				},
				rename: ({ id, title }) => {
					const after = registry.change(id, { title, titleSource: "user", updatedAt: now() });
					const first = after.chatIds[0];
					if (first) {
						void chats.write("rename chat", (handle) =>
							handle.methods.rename({ id: first, title }),
						);
					}
					return after;
				},
				setPinned: ({ id, pinned }) => registry.change(id, { pinned }),
				setArchived: ({ id, archived }) =>
					registry.change(id, { archived, archiveChangedAt: now(), updatedAt: now() }),
				setBranch: ({ id, branch }) => {
					if (requireWorkSession(id).branch === null) {
						throw new KernelError("VALIDATION", "The session doesn't run in a copy.");
					}
					const after = registry.change(id, { branch, updatedAt: now() });
					for (const chatId of after.chatIds) {
						void chats.write("rename the chat's branch", (handle) =>
							handle.methods.setWorktreeBranch({ id: chatId, branch }),
						);
					}
					return after;
				},
				restoreCopy: async ({ id }) => ({ restored: await restoreCopy(requireWorkSession(id)) }),
				remove: removeWorkSession,
				isolationOptions: ({ workspaceId }) => isolationOptions(ctx, workspaceId),
			},
			start: () => forgetClosedWindows(ctx),
		};
	});
	const registry = new WorkSessionRegistry(store, provider, initial);

	/** The restore under way per directory, and the work sessions waiting for it. */
	const restores = new Map<string, { restore: Promise<boolean>; waiting: Set<string> }>();

	/** One restore per directory at a time: a folder still being checked out already exists. */
	function restoreCopy({ id, directory, branch }: WorkSession): Promise<boolean> {
		if (!directory || !wsCtx) return Promise.resolve(false);
		const running = restores.get(directory);
		if (running) {
			running.waiting.add(id);
			return running.restore;
		}
		const waiting = new Set([id]);
		const restore = restoreWorkSessionCopy(wsCtx, { directory, branch })
			.then((restored) => {
				if (restored) recordRestore(directory, waiting);
				return restored;
			})
			.finally(() => restores.delete(directory));
		restores.set(directory, { restore, waiting });
		return restore;
	}

	/** `restoreCopy`, then the work session as it is now; rejects when it was removed meanwhile. */
	async function withCopy(id: string): Promise<WorkSession> {
		await restoreCopy(requireWorkSession(id));
		return requireWorkSession(id);
	}

	/**
	 * Restoring is activity of the work sessions that asked, so cleanup's
	 * inactivity starts over. The Agent Manager links went with the old folder
	 * for every work session in it.
	 */
	function recordRestore(directory: string, waiting: ReadonlySet<string>): void {
		for (const workSession of registry.list()) {
			if (workSession.directory !== directory) continue;
			if (waiting.has(workSession.id)) registry.change(workSession.id, { updatedAt: now() });
			const [chatId] = workSession.chatIds;
			if (chatId) {
				void linkAgentManager(wsCtx!, { directory, chatId, baseRef: workSession.baseRef });
			}
		}
	}

	function requireWorkSession(id: string): WorkSession {
		const workSession = registry.find(id);
		if (!workSession) throw new KernelError("NOT_FOUND", "Session not found.");
		return workSession;
	}
	async function removeWorkSession({
		id,
		removeCopy,
		keepCopy,
	}: {
		readonly id: string;
		readonly removeCopy?: boolean | undefined;
		readonly keepCopy?: boolean | undefined;
	}) {
		const workSession = registry.find(id);
		if (!workSession) return { deleted: false };
		const orphaned = isOrphanedCopySession(registry.list(), id);
		chats.forget(workSession);
		registry.remove(workSession);
		const deletes = workSession.chatIds.map((chatId) =>
			chats.write("delete chat", (handle) => handle.methods.delete({ id: chatId })),
		);
		await Promise.all(deletes);
		// A restore under way would bring the copy back after its removal.
		if (workSession.directory) {
			await restores.get(workSession.directory)?.restore.catch(() => undefined);
		}
		registry.announceDeleted(workSession, {
			removeCopy: Boolean(removeCopy),
			keepCopy: Boolean(keepCopy),
		});
		if (!removeCopy || !orphaned || !workSession.directory) return { deleted: true };
		try {
			await removeWorkSessionCopy(wsCtx!, workSession.directory);
			return { deleted: true, copyRemoved: true };
		} catch (error) {
			return { deleted: true, copyRemoved: false, copyError: errorText(error) };
		}
	}
	/** Removes a work session whose panes couldn't open, with its copy; never throws over that failure. */
	async function discardWorkSession({ id, copyCreated }: WorkSession) {
		const warn = (error: unknown) =>
			sdk.logger.warn(`Could not remove session ${id} after its panes failed to open`, error);
		await removeWorkSession({ id, removeCopy: copyCreated === true }).then(
			({ copyError }) => (copyError ? warn(copyError) : undefined),
			warn,
		);
	}
	/** Marks a new chat as agent-started, or deletes it: unmarked, it could start more agents. */
	async function recordAgentStarted(id: string, chatId: string, startedByChatId: string) {
		try {
			registry.change(id, {
				agentStartedChats: {
					...requireWorkSession(id).agentStartedChats,
					[chatId]: startedByChatId,
				},
			});
		} catch (error) {
			// The caller never learns the chat's id, so only this can delete it.
			await chats.write("delete a chat that couldn't be recorded", (handle) =>
				handle.methods.delete({ id: chatId }),
			);
			throw error;
		}
	}
	function workspaceFolders(workspaceId: string | null) {
		if (!workspaceId) return [];
		const workspace = wsCtx!.domainObjects
			.get(Workspaces)
			?.getState()
			.workspaces.find((candidate) => candidate.id === workspaceId);
		return (workspace?.folders ?? []).map(({ path, isPrimary }) => ({ path, isPrimary }));
	}

	const workSessionsSdk: PluginSdk = {
		...sdk,
		domainObjects: { ...sdk.domainObjects, ...wsCtx!.domainObjects },
	};
	reopenOriginArchives(workSessionsSdk, registry);
	const originImport = importOriginWorkSessions(
		workSessionsSdk,
		registry,
		options.originDatabase,
		options.loadSqlite,
	);
	const chats = followChats(wsCtx!, registry, { createId, after: originImport });

	wsCtx!.domainObjects.get(Workspaces)?.on("deleted", ({ before }) => {
		if (!before) return;
		for (const workSession of registry.list()) {
			if (workSession.workspaceId === before.id) {
				registry.change(workSession.id, { workspaceId: null });
			}
		}
	});

	followVcs(wsCtx!);
}
