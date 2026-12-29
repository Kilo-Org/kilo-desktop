import type { ComponentType, ReactNode } from "react";
import { z } from "zod";
import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";
import type { IconComponent } from "./composer";

/** A snapshot of the hovered answer block, independent of the live transcript. */
export interface ReadingRailActionContext {
	readonly workSessionId: string | null;
	readonly chatId: string | null;
	readonly messageId: string;
	readonly surface: "chat";
	/** Zero-based across all reading surfaces of this reply, as in Reading Mode. */
	readonly blockIndex: number;
	readonly blockText: string;
	/** Final answer only, excluding tool calls and intermediate narration. */
	readonly markdown: string;
	/** Concatenated reply text, as for selection actions. */
	readonly renderedText: string;
}

export interface ReadingRailActionButton {
	readonly icon?: IconComponent;
	readonly iconOnly?: boolean;
	readonly label?: string;
	readonly shortcut?: string;
	readonly hidden?: boolean;
	readonly disabled?: boolean;
	readonly run?: (context: ReadingRailActionContext) => void | Promise<void>;
}

export interface ReadingRailActionStateProps {
	readonly context: ReadingRailActionContext;
	readonly children: (button: ReadingRailActionButton) => ReactNode;
}

export interface ReadingRailActionImplementation {
	readonly Button?: ComponentType<ReadingRailActionStateProps>;
	readonly run?: (context: ReadingRailActionContext) => void | Promise<void>;
}

export const ReadingRailAction = defineExtensionPoint({
	id: "kilo.chat/reading-rail-action",
	kind: "additive",
	description: "An action beside a hovered block of an agent reply in the transcript.",
	metadata: z.object({ title: z.string().min(1) }),
	implementation: implementation<ReadingRailActionImplementation>("renderer"),
});
