import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

const workspaceRequestSchema = z.object({
	workspaceDirectory: z.string().min(1).max(32_768),
});

const fileRequestSchema = workspaceRequestSchema.extend({
	relativePath: z.string().min(1).max(32_768),
});

export const FILE_EXISTENCE_BATCH_LIMIT = 512;
export const FILE_LINK_MATCH_LIMIT = 50;

export const filesListResultSchema = z.object({
	paths: z.array(z.string()),
	truncated: z.boolean(),
});

/**
 * Largest table file main will read and ship whole. Loads are all-or-error on
 * the renderer's main thread, so this bounds payload and decode time; it is
 * not a Parquet or WASM limit. The renderer passes the same number to Sift so
 * a file main ships is never refused on arrival.
 */
export const TABLE_LIMIT_BYTES = 64 * 1024 * 1024;

export const binaryTableFormatSchema = z.enum(["parquet"]);
export type BinaryTableFormat = z.infer<typeof binaryTableFormatSchema>;

export const fileReadResultSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("text"),
		contents: z.string(),
		byteLength: z.number().int().nonnegative(),
		truncated: z.boolean(),
		revision: z.string().optional(),
	}),
	z.object({
		kind: z.literal("image"),
		mimeType: z.string(),
		base64: z.string(),
		byteLength: z.number().int().nonnegative(),
	}),
	z.object({
		kind: z.literal("table"),
		format: binaryTableFormatSchema,
		base64: z.string(),
		byteLength: z.number().int().nonnegative(),
		revision: z.string(),
	}),
	z.object({
		kind: z.literal("unsupported"),
		reason: z.enum(["binary", "too-large", "preview-deferred", "invalid-table"]),
		byteLength: z.number().int().nonnegative(),
	}),
]);
export type FileReadResult = z.infer<typeof fileReadResultSchema>;

export const fileWriteResultSchema = z.discriminatedUnion("status", [
	z.object({ status: z.literal("saved"), revision: z.string() }),
	z.object({ status: z.literal("conflict"), diskRevision: z.string() }),
]);
export type FileWriteResult = z.infer<typeof fileWriteResultSchema>;

export const fileVcsStatusSchema = z.enum(["added", "modified", "deleted", "renamed", "untracked"]);
export type FileVcsStatus = z.infer<typeof fileVcsStatusSchema>;

export const fileVcsStatusEntrySchema = z.object({
	path: z.string(),
	status: fileVcsStatusSchema,
});
export type FileVcsStatusEntry = z.infer<typeof fileVcsStatusEntrySchema>;

export const fileLinkResolutionSchema = z.object({
	kind: z.enum(["exact", "matches", "none"]),
	paths: z.array(z.string()).max(FILE_LINK_MATCH_LIMIT),
	truncated: z.boolean(),
});
export type FileLinkResolution = z.infer<typeof fileLinkResolutionSchema>;

export const fileInputSchema = fileRequestSchema;
const existingPathsInputSchema = workspaceRequestSchema.extend({
	relativePaths: z.array(z.string().min(1).max(32_768)).min(1).max(FILE_EXISTENCE_BATCH_LIMIT),
});
const createInputSchema = fileRequestSchema.extend({ contents: z.string() });
const writeInputSchema = fileRequestSchema.extend({
	contents: z.string(),
	expectedRevision: z.string().regex(/^[a-f\d]{64}$/u),
	force: z.boolean().optional(),
});
const renameInputSchema = fileRequestSchema.extend({
	/** The new name inside the same folder: no path separators. */
	newName: z.string().min(1).max(255),
});
const renameResultSchema = z.object({ relativePath: z.string() });

/**
 * The files and folders on disk inside workspace folders, read, written,
 * renamed and trashed in main. Every call checks its folder is a workspace
 * folder (or a managed copy of one) and stays inside it.
 */
export const Files = defineDomainObject({
	id: "kilo.work-sessions/files",
	home: "main",
	description: "The files and folders inside workspace folders, and what can be done with them.",
	state: z.object({}),
	methods: {
		/** Every path in the folder (folders end in `/`), sorted; capped. */
		list: method(workspaceRequestSchema, filesListResultSchema),
		/**
		 * The folder's files only, skipping gitignored paths (`node_modules`,
		 * `.venv`, …) and nested worktrees, sorted; capped. What `@` mentions offer.
		 */
		listFiles: method(workspaceRequestSchema, filesListResultSchema),
		/** Finds a file a link names: exactly, or by its path's ending. */
		resolveFileLink: method(fileInputSchema, fileLinkResolutionSchema),
		/** Which of the paths are files inside the folder. */
		existingPaths: method(existingPathsInputSchema, z.object({ paths: z.array(z.string()) })),
		/**
		 * The absolute path of an existing file or folder, symlinks resolved, for
		 * handing to another program; refused when it leads outside the folder.
		 */
		resolve: method(fileInputSchema, z.object({ path: z.string() })),
		read: method(fileInputSchema, fileReadResultSchema),
		/**
		 * Creates a text file in an existing folder. Never overwrites: a taken
		 * name gets a number (`Chart 2.html`), so use the path it returns.
		 */
		create: method(createInputSchema, z.object({ relativePath: z.string() })),
		/** Saves text over the revision the caller read, unless `force`. */
		write: method(writeInputSchema, fileWriteResultSchema),
		/** Version control status of the folder's files; null outside a repository root. */
		vcsStatus: method(
			workspaceRequestSchema,
			z.object({ entries: z.array(fileVcsStatusEntrySchema) }).nullable(),
		),
		/** Renames a file or folder inside its folder; refuses a name already taken. */
		rename: method(renameInputSchema, renameResultSchema),
		trash: method(fileInputSchema, z.object({ trashed: z.literal(true) })),
	},
});
