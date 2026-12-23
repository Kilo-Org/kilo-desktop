import type { ComponentType, ReactNode } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

import type { IconComponent } from "./composer";

/** The agent reply an action is on. */
export interface MessageActionContext {
	/** The work session (`kilo.work-sessions/work-sessions`) the transcript belongs to. */
	readonly workSessionId: string | null;
	/** The Kilo chat (`kilo.core/chats`) the reply is in. */
	readonly chatId: string | null;
	readonly messageId: string;
	/**
	 * The reply's final answer as markdown: the text after its last tool call,
	 * without reasoning, tool calls, tool output, or what the agent said
	 * between tool calls (the work the transcript folds away). Empty when no
	 * text follows the last tool call.
	 */
	readonly text: string;
}

export const messageActionSlotSchema = z.enum(["bar", "more"]);
/**
 * - `bar`: an icon button in the reply's action bar, after Copy.
 * - `more`: an item in the action bar's More menu.
 */
export type MessageActionSlot = z.output<typeof messageActionSlotSchema>;

/** How an action looks right now; every field is optional. */
export interface MessageActionButton {
	readonly icon?: IconComponent;
	/** Accessible name; the contribution's title by default. */
	readonly ariaLabel?: string;
	/** For `bar`: the tooltip; the accessible name by default. */
	readonly tooltip?: ReactNode;
	/** For `more`: the item's text; the contribution's title by default. */
	readonly label?: string;
	readonly disabled?: boolean;
	/** For `bar`: drawn pressed, for a toggle (`aria-pressed`). */
	readonly pressed?: boolean;
	/**
	 * For `bar`: keeps the action bar showing while true, even when the reply
	 * is not the last one and the pointer is away (an action still running).
	 */
	readonly pinned?: boolean;
	/** Leaves the action out. */
	readonly hidden?: boolean;
	/** Runs on click, ahead of the implementation's `run` and the contribution's `command`. */
	readonly run?: () => void;
}

/**
 * Props of a component that reads the action's own state with hooks and
 * returns `children(button)`, so the action bar draws the control from it.
 */
export interface MessageActionStateProps {
	readonly context: MessageActionContext;
	readonly children: (button: MessageActionButton) => ReactNode;
}

export interface MessageActionImplementation {
	/** How the action looks; a plain button with the contribution's title by default. */
	readonly Button?: ComponentType<MessageActionStateProps>;
	/** Runs on click; a contribution with `command` needs none. */
	readonly run?: (context: MessageActionContext) => void | Promise<void>;
}

/**
 * An action on a finished agent reply: an icon button in its action bar
 * (`bar`) or an item in its More menu (`more`). The action bar draws the
 * control; a `Button` component reads the action's own state with hooks and
 * hands it what to draw through `children`. A click runs the button's `run`,
 * else the implementation's `run`, else the contribution's `command` (with
 * the context as its argument). Ordered by priority, highest first. Not
 * shown on a reply that is still streaming.
 */
export const MessageAction = defineExtensionPoint({
	id: "kilo.chat/message-action",
	kind: "additive",
	description: "A button or More-menu item on an agent reply.",
	metadata: z.object({
		slot: messageActionSlotSchema.default("bar"),
		/** Accessible name, tooltip and menu text. */
		title: z.string().min(1),
		/** The command run on click (`kernel/command` key). */
		command: z.string().optional(),
	}),
	implementation: implementation<MessageActionImplementation>("renderer", { required: false }),
});
