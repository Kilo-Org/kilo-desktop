import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

export const MEMORY_GROUPS = ["project", "environment", "corrections"] as const;

const memoryNoteSchema = z.object({
	/** Kilo's id for the note, e.g. `project.md:Facts:testing`. */
	id: z.string(),
	/** The note's key within its group; forgetting and editing use it. */
	key: z.string(),
	group: z.enum(MEMORY_GROUPS),
	/** The heading it sits under in its group, e.g. `Facts`. */
	section: z.string(),
	text: z.string(),
	/** When it was last saved, in ms. */
	updatedAt: z.number().nullable(),
});
export type MemoryNote = z.output<typeof memoryNoteSchema>;

export const projectMemorySchema = z.object({
	enabled: z.boolean(),
	/** Where Kilo keeps the notes: the user's data folder, outside the project. */
	folder: z.string(),
	notes: z.array(memoryNoteSchema),
});
export type ProjectMemory = z.output<typeof projectMemorySchema>;

const directoryInput = z.object({ directory: z.string().min(1) });

/**
 * Kilo's project memory: short notes agents keep about one project (its
 * folder) and read at the start of a session. Kilo stores them on this
 * computer, outside the project, so they are never shared through git.
 */
export const KiloProjectMemory = defineDomainObject({
	id: "kilo.core/project-memory",
	home: "main",
	description: "Kilo's project memory: notes agents keep about a project.",
	state: z.object({}),
	methods: {
		read: method(directoryInput, projectMemorySchema),
		/** Turns memory on (creating its notes) or off (keeping them). */
		setEnabled: method(directoryInput.extend({ enabled: z.boolean() }), projectMemorySchema),
		/** Saves a note; with `replaces`, the note with that key is forgotten first (an edit). */
		remember: method(
			directoryInput.extend({
				text: z.string().min(1),
				group: z.enum(MEMORY_GROUPS).default("project"),
				replaces: z.string().min(1).optional(),
			}),
			projectMemorySchema,
		),
		forget: method(directoryInput.extend({ key: z.string().min(1) }), projectMemorySchema),
	},
});
