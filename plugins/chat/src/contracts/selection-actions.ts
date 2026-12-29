import type { ComponentType, ReactNode } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";
import type { SavedItem } from "@kilo-desktop/plugin-work-sessions/contracts";
import type { TextQuote } from "@kilo-desktop/ui/lib/reading/text-anchor";

import type { IconComponent } from "./composer";

/** Where the selected reply text is shown: the chat transcript or the Focus reader. */
export type SelectionActionSurface = "chat" | "focus";

/** What the selection menu is acting on: newly selected text or text already saved. */
export type SelectionActionMode = "save" | "remove";

interface SelectionActionBaseContext {
	/** The work session (`kilo.work-sessions/work-sessions`) the reply belongs to. */
	readonly workSessionId: string | null;
	/** The Kilo chat (`kilo.core/chats`) the reply is in. */
	readonly chatId: string | null;
	readonly messageId: string;
	readonly surface: SelectionActionSurface;
}

/** The context of a selection the person can save. */
export interface SelectionSaveActionContext extends SelectionActionBaseContext {
	readonly mode: "save";
	/**
	 * The selected rendered reply text and its ~32-character context, with
	 * `startHint` indexing into `renderedText`.
	 */
	readonly quote: TextQuote;
	/**
	 * The reply's final answer as markdown: the text after its last tool call,
	 * without reasoning, tool calls, tool output, or what the agent said
	 * between tool calls. Empty when no text follows the last tool call.
	 */
	readonly markdown: string;
	/**
	 * The concatenated text of the reply's rendered reading surfaces. A
	 * consumer can map `quote.exact` at `quote.startHint` back into `markdown`.
	 */
	readonly renderedText: string;
}

/** The context of a click on text that is already saved. */
export interface SelectionRemoveActionContext extends SelectionActionBaseContext {
	readonly mode: "remove";
	/** The saved item being acted on, snapshotted when the menu opened. */
	readonly item: SavedItem;
}

/**
 * What a selection action is given: a snapshot taken when the selection
 * opened, unaffected by later selection changes or menu dismissal.
 */
export type SelectionActionContext = SelectionSaveActionContext | SelectionRemoveActionContext;

/** How an action looks right now; every field is optional. */
export interface SelectionActionButton {
	readonly icon?: IconComponent;
	/** Accessible name; the visible label, then the contribution's title, by default. */
	readonly ariaLabel?: string;
	/** Visible label; the contribution's title by default. */
	readonly label?: string;
	/** Draws only the icon (the accessible name still comes from `ariaLabel` or the title). */
	readonly iconOnly?: boolean;
	readonly disabled?: boolean;
	/** Leaves the action out. */
	readonly hidden?: boolean;
	/** Draws a divider before the action when another visible action precedes it. */
	readonly dividerBefore?: boolean;
	/**
	 * Leaves the menu open after the action runs; the action dismisses or
	 * replaces it itself (the built-in Save switches the menu to Remove).
	 */
	readonly keepOpen?: boolean;
	/** Runs on click, ahead of the implementation's `run` and the contribution's `command`. */
	readonly run?: () => void | Promise<void>;
}

/**
 * Props of a component that reads the action's own state with hooks and
 * returns `children(button)`, so the selection menu draws the control from it.
 */
export interface SelectionActionStateProps {
	readonly context: SelectionActionContext;
	readonly children: (button: SelectionActionButton) => ReactNode;
}

export interface SelectionActionImplementation {
	/** How the action looks; a plain label button with the contribution's title by default. */
	readonly Button?: ComponentType<SelectionActionStateProps>;
	/** Runs on click; a contribution with `command` needs none. */
	readonly run?: (context: SelectionActionContext) => void | Promise<void>;
}

/**
 * An action in the menu next to selected reply text, in the chat transcript
 * (`surface: "chat"`) or the Focus reader (`surface: "focus"`). In save mode
 * it acts on new selected text; in remove mode on a saved item. The menu
 * draws the control; a `Button` component reads the action's own state with
 * hooks and hands it what to draw through `children`. A click runs the
 * button's `run`, else the implementation's `run`, else the contribution's
 * `command` (with the context snapshot as its argument), then dismisses the
 * menu unless the action keeps it open. Ordered by priority, highest first.
 */
export const SelectionAction = defineExtensionPoint({
	id: "kilo.chat/selection-action",
	kind: "additive",
	description: "An action in the menu next to selected reply text.",
	metadata: z.object({
		/** Label and accessible name of the action. */
		title: z.string().min(1),
		/** The command run on click (`kernel/command` key). */
		command: z.string().optional(),
	}),
	implementation: implementation<SelectionActionImplementation>("renderer", { required: false }),
});
