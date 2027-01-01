import { z } from "zod";

import { defineDomainObject, defineEntity, method } from "@kilo-desktop/kernel";
import { chatModelSchema, chatSummarySchema } from "@kilo-desktop/plugin-core/contracts";

/** One work session, resolved by `kilo.work-sessions/work-sessions`; keyed by its id. */
export const WorkSessionEntity = defineEntity({
	id: "kilo.work-sessions/work-session",
	description:
		"A work session: a workspace, where it works and the chats it holds, keyed by its id.",
});

/** The title of a work session nobody has named and no chat has titled yet. */
export const DEFAULT_WORK_SESSION_TITLE = "New session";

/**
 * The title a work session gets when it is created, before any chat titles
 * it: "New session - <ISO time>", as Kilo titles a new chat, so a session
 * started without the agent reads like one started with it.
 */
export function defaultWorkSessionTitle(createdAt: number): string {
	return `${DEFAULT_WORK_SESSION_TITLE} - ${new Date(createdAt).toISOString()}`;
}

/**
 * How a work session is isolated: the workspace's own checkout, a new copy
 * the `vcs` contribution made for it, or an existing copy it picked.
 */
export const WORK_SESSION_ISOLATION_KINDS = ["local", "new-copy", "existing-copy"] as const;
export type WorkSessionIsolationKind = (typeof WORK_SESSION_ISOLATION_KINDS)[number];

export const workSessionSchema = z.object({
	/** `wses_…` — never a chat id. */
	id: z.string(),
	title: z.string(),
	/** Where the title came from: still the default, its first chat, or the person. */
	titleSource: z.enum(["default", "chat", "user"]),
	pinned: z.boolean(),
	archived: z.boolean(),
	/**
	 * When the archived state last changed (ms). A chat archived on the server
	 * after this archives the work session; the person's later choice wins. 0
	 * for a work session adopted from origin that no one has archived or
	 * restored here yet.
	 */
	archiveChangedAt: z.number(),
	workspaceId: z.string().nullable(),
	/** The copy's branch (`kilo/…`) when the work session runs in an isolated copy. */
	branch: z.string().nullable(),
	/** Where its chats run: its copy, or the workspace's primary folder. */
	directory: z.string().nullable(),
	/** Kilo chat (`ses_…`) ids, oldest first, from the chats' `workSessionId` stamp. */
	chatIds: z.array(z.string()),
	createdAt: z.number(),
	updatedAt: z.number(),
	/**
	 * How the work session was isolated when it was created. Absent for work
	 * sessions adopted from chats, whose directory and branch follow their chats.
	 */
	isolation: z.enum(WORK_SESSION_ISOLATION_KINDS).optional(),
	/** The ref a created copy's branch was cut from. */
	baseRef: z.string().optional(),
	/** True when kilo.work-sessions created the copy (not one picked from existing ones). */
	copyCreated: z.boolean().optional(),
	/** The chat whose agent created the work session (`open_work_session`); absent when a person did. */
	createdByChatId: z.string().optional(),
	/**
	 * Its chats that another chat's agent started (`start_agent`) and their
	 * forks, by chat id, with the chat that started each. Saved, so an agent-started chat still
	 * can't start more after a restart.
	 */
	agentStartedChats: z.record(z.string(), z.string()).optional(),
});
export type WorkSession = z.output<typeof workSessionSchema>;

/**
 * Where a new work session works: the workspace's own checkout, a new copy
 * cut from `baseBranch` (default: the default branch), or an existing copy.
 * Without a `vcs` contribution only `local` is possible.
 */
export const workSessionIsolationSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("local") }),
	z.object({ kind: z.literal("new-copy"), baseBranch: z.string().min(1).optional() }),
	z.object({ kind: z.literal("existing-copy"), directory: z.string().min(1) }),
]);
export type WorkSessionIsolation = z.output<typeof workSessionIsolationSchema>;

/**
 * A pane a new work session starts with: a pane kind by its contribution key,
 * a web page, or a file. A file is named by its path in one of the
 * workspace's folders, `folder` (default: the primary one), and opened in the
 * new work session's own copy of it.
 */
export const newSessionPaneSchema = z.union([
	z.strictObject({ kind: z.string().min(1) }),
	z.strictObject({ url: z.string().min(1) }),
	z.strictObject({
		file: z.object({ folder: z.string().min(1).optional(), path: z.string().min(1) }),
	}),
]);
export type NewSessionPane = z.output<typeof newSessionPaneSchema>;

/** True when another chat's agent started the chat, in any work session. */
export function isAgentStartedChat(workSessions: readonly WorkSession[], chatId: string): boolean {
	return workSessions.some(({ agentStartedChats }) =>
		agentStartedChats ? Object.hasOwn(agentStartedChats, chatId) : false,
	);
}

export const isolationOptionsSchema = z.object({
	/** The workspace's primary folder. */
	directory: z.string(),
	currentBranch: z.string().nullable(),
	defaultBranch: z.string().nullable(),
	/** Local branches, then remote-tracking ones; empty for a repository without commits. */
	branches: z.array(
		z.object({
			name: z.string(),
			kind: z.enum(["local", "remote"]),
			ref: z.string(),
			upstream: z.string().nullable(),
		}),
	),
	recentBranches: z.array(z.string()),
	/** The repository's other copies inside workspace folders. */
	copies: z.array(z.object({ directory: z.string(), name: z.string(), branch: z.string() })),
});
export type IsolationOptions = z.output<typeof isolationOptionsSchema>;

/**
 * True when the work session runs in a copy no other work session shares,
 * so deleting it may offer to remove the copy.
 */
export function isOrphanedCopySession(workSessions: readonly WorkSession[], id: string): boolean {
	const own = workSessions.find((workSession) => workSession.id === id);
	if (!own?.branch || !own.directory) return false;
	return workSessions.every((other) => other.id === id || other.directory !== own.directory);
}

const workSessionIdInput = z.object({ id: z.string().min(1) });

/** What a window shows. */
export const windowOnScreenSchema = z.object({
	/** Its open work session; null when it has none or something covers it. */
	workSessionId: z.string().nullable(),
	/** False while the window is hidden or minimized. */
	visible: z.boolean(),
});
export type WindowOnScreen = z.output<typeof windowOnScreenSchema>;

export const workSessionsStateSchema = z.object({
	workSessions: z.array(workSessionSchema),
	/** What each window shows, by window id; read it with `onScreenNow`. */
	onScreen: z.record(z.string(), windowOnScreenSchema),
});
export type WorkSessionsState = z.output<typeof workSessionsStateSchema>;

/** The work sessions a person can see right now, and whether any window is visible at all. */
export function onScreenNow(onScreen: WorkSessionsState["onScreen"]): {
	readonly visible: boolean;
	readonly workSessionIds: ReadonlySet<string>;
} {
	const windows = Object.values(onScreen).filter(({ visible }) => visible);
	return {
		visible: windows.length > 0,
		workSessionIds: new Set(windows.flatMap(({ workSessionId }) => workSessionId ?? [])),
	};
}

/**
 * Every work session, shared by every window, and which are on screen. A work session holds the Kilo
 * chats stamped with its id (`kilo.core/chats`); its title follows its first
 * chat's until the person renames it, and archiving follows its chats.
 */
export const WorkSessions = defineDomainObject({
	id: "kilo.work-sessions/work-sessions",
	home: "main",
	description:
		"Every work session: create, rename, pin, archive and delete, and the chats it holds.",
	state: workSessionsStateSchema,
	lookup: (state, id) => state.workSessions.find((workSession) => workSession.id === id),
	entity: WorkSessionEntity,
	methods: {
		/**
		 * Creates a work session. With `isolation` it is placed now: a copy is
		 * created or resolved in the workspace's repository by the `vcs`
		 * contribution (one it created is removed again when the work session
		 * can't be created). `panes` open in it in order, the first active.
		 * One that can't open is refused before the work session exists where
		 * that can be known; if opening fails after that, the work session is
		 * removed again, so listeners may see `created` and then `deleted`.
		 */
		create: method(
			z.object({
				workspaceId: z.string().nullable().optional(),
				title: z.string().optional(),
				isolation: workSessionIsolationSchema.optional(),
				/** The chat whose agent asks for it. */
				createdByChatId: z.string().min(1).optional(),
				panes: z.array(newSessionPaneSchema).optional(),
			}),
			workSessionSchema,
		),
		/**
		 * Creates a Kilo chat in the work session (`kilo.core/chats`), stamped
		 * with its id, workspace, folders and branch, in its directory. Fails
		 * without kilo.core's chats.
		 */
		createChat: method(
			workSessionIdInput.extend({
				agent: z.string().min(1).optional(),
				model: chatModelSchema.optional(),
				title: z.string().trim().min(1).optional(),
				/** The chat whose agent starts it. */
				startedByChatId: z.string().min(1).optional(),
			}),
			chatSummarySchema,
		),
		/**
		 * Asks the main window to show the work session (`open-requested`), for
		 * callers in main and in pop-outs, which can't reach the main window's
		 * `kilo.work-sessions/work-session-navigation`. It doesn't bring that window to the front.
		 * Does nothing while no main window is open.
		 */
		requestOpen: method(workSessionIdInput, z.undefined()),
		/** A window says what it shows; kilo.work-sessions' own windows only. */
		reportOnScreen: method(windowOnScreenSchema, z.undefined()),
		/**
		 * Forks one of the work session's chats at a user message
		 * (`kilo.core/chats` `fork`): a new chat in the same work session and
		 * directory, listed in it before this resolves. A fork of an
		 * agent-started chat counts as agent-started. `NOT_FOUND` when the
		 * chat isn't the work session's.
		 */
		forkChat: method(
			workSessionIdInput.extend({
				chatId: z.string().min(1),
				messageId: z.string().min(1),
			}),
			chatSummarySchema,
		),
		rename: method(
			workSessionIdInput.extend({ title: z.string().trim().min(1) }),
			workSessionSchema,
		),
		setPinned: method(workSessionIdInput.extend({ pinned: z.boolean() }), workSessionSchema),
		setArchived: method(workSessionIdInput.extend({ archived: z.boolean() }), workSessionSchema),
		/**
		 * Records that the work session's copy branch was renamed (its chats'
		 * stamps are rewritten too). Fails for a work session without a copy.
		 */
		setBranch: method(workSessionIdInput.extend({ branch: z.string().min(1) }), workSessionSchema),
		/**
		 * Makes sure the folder of the work session's copy is there, recreating
		 * one removed from disk (by automatic cleanup, say) on its branch. Call
		 * it before running anything in the folder; it does nothing when the
		 * folder is there or the work session has no copy. Rejects when the
		 * folder is gone and can't be recreated.
		 */
		restoreCopy: method(workSessionIdInput, z.object({ restored: z.boolean() })),
		/**
		 * Deletes the work session and (best effort) its chats on the Kilo
		 * server. `removeCopy` then removes its copy when no other work session
		 * shares it, after releasing the directory's Kilo instance; a removal
		 * that fails is reported in `copyError`, the work session staying deleted.
		 * `keepCopy` signals that the user explicitly asked to leave the copy on
		 * disk, so automatic copy cleanup skips this deletion.
		 */
		remove: method(
			workSessionIdInput.extend({
				removeCopy: z.boolean().optional(),
				keepCopy: z.boolean().optional(),
			}),
			z.object({
				deleted: z.boolean(),
				copyRemoved: z.boolean().optional(),
				copyError: z.string().optional(),
			}),
		),
		/**
		 * What a new work session in the workspace can be isolated in: its
		 * branches and existing copies. Null without a `vcs` contribution or a
		 * repository.
		 */
		isolationOptions: method(
			z.object({ workspaceId: z.string().min(1) }),
			isolationOptionsSchema.nullable(),
		),
	},
	events: {
		created: z.object({ workSession: workSessionSchema }),
		updated: z.object({ before: workSessionSchema, after: workSessionSchema }),
		/** The main window should show the work session (`requestOpen`). */
		"open-requested": z.object({ workSessionId: z.string() }),
		deleted: z.object({
			workSession: workSessionSchema,
			/** True when the caller asked `remove` to remove the session's copy itself. */
			removeCopy: z.boolean().optional(),
			/** True when the user explicitly asked to keep the session's copy on disk. */
			keepCopy: z.boolean().optional(),
		}),
	},
});
