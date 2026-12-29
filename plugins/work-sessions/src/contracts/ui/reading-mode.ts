import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

export type {
	PaneReading,
	PaneReadingView,
	ReadablePane,
} from "@kilo-desktop/ui/lib/reading/pane-reading";

/** True in a window while its active pane can be read in Reading Mode, or Reading Mode is open. */
export const READING_AVAILABLE_KEY = "kilo.work-sessions/readingAvailable";
/** Reads the active pane in Reading Mode, or leaves it. */
export const TOGGLE_READING_MODE_COMMAND = "kilo.work-sessions/toggle-reading-mode";

const nothing = z.undefined();

export const readingSchema = z.object({
	workSessionId: z.string(),
	paneId: z.string(),
	/** What is read, in its pane kind's words: `reply`, `plan`, `file`. */
	surface: z.string(),
	startedAt: z.number(),
});
export type ReadingNow = z.output<typeof readingSchema>;

export const readingExitReasonSchema = z.enum([
	"escape",
	"exit-button",
	"shortcut",
	"session-switched",
	"pane-closed",
	"window-closed",
	"other",
]);

/**
 * What the person is reading full-window in this window, and when that ends:
 * when they leave, switch work session, open a work sessions view over it, or
 * its pane closes. Only the main window has it. A pane kind offers its
 * content through `PaneProps.reading`; one pane is read at a time.
 */
export const ReadingMode = defineDomainObject({
	id: "kilo.work-sessions/reading-mode",
	home: "renderer",
	description: "What this window is reading full-window, and when that ends.",
	state: z.object({
		reading: readingSchema.nullable(),
		/** Whether the active pane has something to read. */
		available: z.boolean(),
	}),
	methods: {
		/**
		 * Reads the active pane from the block nearest its middle; what is being
		 * read already goes on. `entered: false` when there is nothing to read.
		 */
		enter: method(nothing, z.object({ entered: z.boolean() })),
		/** Leaves Reading Mode, if it is open. */
		exit: method(nothing, nothing),
	},
	events: {
		entered: readingSchema,
		exited: readingSchema.extend({
			reason: readingExitReasonSchema,
			/** Whether text was copied while reading. */
			copied: z.boolean(),
		}),
	},
});
