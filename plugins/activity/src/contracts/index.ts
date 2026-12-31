import { z } from "zod";
import { defineDomainObject, method, type PluginDefinitions } from "@kilo-desktop/kernel";
import {
	discoveryOutcome,
	discoverySuggestion,
	discoverySource,
	MAX_EVIDENCE,
} from "@kilo-desktop/plugin-core/contracts";

export const ACTIVITY_VIEW = "kilo.activity/activity";
export type Source = z.infer<typeof discoverySource>;
const sourceInput = z.object({ source: discoverySource });
const sourceState = sourceInput.extend({
	status: z.enum(["disconnected", "authorizing", "checking", "complete", "failed", "reconnect"]),
	label: z.string().optional(),
	scopes: z.array(z.string()),
	message: z.string().optional(),
	lastSuccess: z.number().optional(),
	accountId: z.string().optional(),
});
export type SourceState = z.infer<typeof sourceState>;
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** A file kept with a task. Its contents stay in main until something asks for them. */
const attachment = z.object({
	id: z.string(),
	name: z.string(),
	mime: z.string(),
	size: z.number(),
});
export type Attachment = z.infer<typeof attachment>;
const attachmentFile = z.object({
	name: z.string().min(1).max(255),
	mime: z.string().max(255),
	/** Base64, which takes four characters for every three bytes. */
	data: z.string().max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4),
});
export type AttachmentFile = z.infer<typeof attachmentFile>;
export const MAX_TITLE = 500;
export const MAX_NOTE = 10_000;
const title = z.string().trim().min(1).max(MAX_TITLE);
const note = z.string().trim().max(MAX_NOTE);
/** A task: suggested by a check, or added by the person (`manual`), who may give no evidence. */
const card = discoverySuggestion.extend({
	id: z.string(),
	title,
	evidence: z.array(discoverySuggestion.shape.evidence.element).max(MAX_EVIDENCE),
	updatedAt: z.number(),
	/** The person picked `workspaceId`, so later checks keep it. */
	workspaceChosen: z.boolean().optional(),
	/** The person added it, so checks never change or remove it. */
	manual: z.boolean().optional(),
	note: note.optional(),
	attachments: z.array(attachment).optional(),
	/** The work session started from it. While that exists, it says whether the task is archived. */
	workSessionId: z.string().optional(),
	/** When it was archived without a work session. */
	archivedAt: z.number().optional(),
	/** What finished it, when a check moved it to Done rather than the person. */
	finished: z.string().optional(),
	/** The person reopened it after a check finished it, so checks leave it alone. */
	reopened: z.boolean().optional(),
	/** Only the links of a deleted suggestion remain, so checks don't suggest it again. */
	deleted: z.boolean().optional(),
	/** It came back to To-do, so only a check that finds it finished removes it. */
	kept: z.boolean().optional(),
	/** A check added it, and the person has not opened, started, snoozed or checked it off yet. */
	unread: z.boolean().optional(),
});
export type Card = z.infer<typeof card>;
const taskInput = z.object({ id: z.string() });
const attachmentInput = taskInput.extend({ attachmentId: z.string() });
const run = z.object({
	id: z.string(),
	agentId: z.string(),
	startedAt: z.number(),
	finishedAt: z.number().optional(),
	sources: z.array(discoverySource),
	outcomes: z.array(discoveryOutcome),
});
export type Run = z.infer<typeof run>;
const state = z.object({
	signedIn: z.boolean(),
	sources: z.array(sourceState),
	cards: z.array(card),
	runs: z.array(run),
	/** Checks while the app is running. Queues saved before this existed have them off. */
	background: z
		.object({ enabled: z.boolean(), nextCheckAt: z.number().optional() })
		.default({ enabled: false }),
	/** Tasks and work sessions put off, by id. A null `until` lasts until the person ends it. */
	snoozed: z.record(z.string(), z.object({ until: z.number().nullable() })).default({}),
});
export type ActivityState = z.infer<typeof state>;
export const Tasks = defineDomainObject({
	id: "kilo.activity/tasks",
	home: "main",
	description: "To-dos and where each one stands, approved sources and recent discovery runs.",
	state,
	lookup: ({ cards }, id) => cards.find((card) => card.id === id),
	methods: {
		connect: method(sourceInput, z.undefined()),
		disconnect: method(sourceInput, z.undefined()),
		refresh: method(z.object({}), z.undefined()),
		cancel: method(z.object({}), z.undefined()),
		setBackgroundChecks: method(z.object({ enabled: z.boolean() }), z.undefined()),
		/** Where the task's session starts; null for no workspace. */
		setWorkspace: method(taskInput.extend({ workspaceId: z.string().nullable() }), z.undefined()),
		addTask: method(
			z.object({
				title,
				note: note.optional(),
				workspaceId: z.string().nullable(),
				attachments: z.array(attachmentFile).max(MAX_ATTACHMENTS).optional(),
			}),
			taskInput,
		),
		/**
		 * Deletes a task, with its attachments and work session, or a work session no task
		 * started. `worktree` says what happens to one that only this work session uses.
		 */
		remove: method(
			taskInput.extend({ worktree: z.enum(["keep", "delete"]).optional() }),
			/** Why the worktree is still there, when it was to be deleted. */
			z.object({ worktreeError: z.string().optional() }),
		),
		readAttachment: method(attachmentInput, attachmentFile),
		/** Shows an attachment in the OS file manager. */
		revealAttachment: method(attachmentInput, z.undefined()),
		/** The person opened the task's details. */
		markRead: method(taskInput, z.undefined()),
		/** Records the work session started from a task. */
		startTask: method(taskInput.extend({ workSessionId: z.string() }), z.undefined()),
		/** `id` is a task's, or a work session's that no task started. */
		snooze: method(taskInput.extend({ until: z.number().nullable() }), z.undefined()),
		unsnooze: method(taskInput, z.undefined()),
		/** Archives or restores a task, through its work session when it has one, or a work session. */
		setArchived: method(taskInput.extend({ archived: z.boolean() }), z.undefined()),
		clear: method(z.object({}), z.undefined()),
	},
});
export const ACTIVITY_DEFINITIONS: PluginDefinitions = { domainObjects: [Tasks] };
