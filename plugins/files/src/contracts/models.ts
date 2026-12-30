import { z } from "zod";

const openFilePaneSchema = z.object({
	workSessionId: z.string().min(1).max(256),
	paneId: z.string().min(1).max(256),
});
export const openFileReportSchema = openFilePaneSchema.extend({
	/** The absolute path of the file the pane shows. */
	path: z.string().min(1).max(32_768),
	dirty: z.boolean(),
	saving: z.boolean(),
});
export const openFileSchema = openFileReportSchema.extend({
	/** The window showing the pane. */
	windowId: z.string(),
});
export type OpenFile = z.infer<typeof openFileSchema>;
export const openFileForgetSchema = openFilePaneSchema;
export const openFilesMovedSchema = z.object({
	workSessionId: z.string().min(1).max(256),
	/** Absolute paths of the renamed entry, before and after. */
	from: z.string().min(1).max(32_768),
	to: z.string().min(1).max(32_768),
});
export type OpenFilesMoved = z.infer<typeof openFilesMovedSchema>;

export const openFileInputSchema = z.object({
	workSessionId: z.string().min(1),
	path: z.string().min(1).max(32_768),
	line: z.number().int().positive().optional(),
	column: z.number().int().positive().optional(),
});

export const openedFileSchema = z.object({
	paneId: z.string(),
	/** The work session's folder holding the file, and the file's path in it. */
	workspaceDirectory: z.string(),
	relativePath: z.string(),
});
export type OpenedFile = z.output<typeof openedFileSchema>;
