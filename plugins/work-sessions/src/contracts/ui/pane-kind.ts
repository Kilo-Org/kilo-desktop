import type { ComponentType } from "react";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

import { paneKindMetadataSchema, type Pane, type PaneStatus } from "../model/panes";
import type { WorkSession } from "../model/work-sessions";
import type { PaneReading } from "./reading-mode";

/** What a pane kind's component is given. */
export interface PaneProps {
	readonly workSessionId: string;
	readonly pane: Pane;
	/** The work session's workspace, when it has one. */
	readonly workspaceId: string | null;
	/** Where the work session works: its copy, else its workspace's primary folder. */
	readonly directory: string | null;
	/** True while the pane is the one shown in its group. */
	readonly visible: boolean;
	/** Reading Mode for this pane; absent where the window has none (a pop-out). */
	readonly reading?: PaneReading;
}

/**
 * Live display titles for panes of a kind, without rewriting their saved
 * `pane.title`. `get` returns undefined to fall back to the saved title;
 * `subscribe` reports when any pane's title may have changed.
 */
export interface PaneTitleSource {
	get(pane: Pane): string | undefined;
	subscribe(listener: () => void): () => void;
}

export interface PaneImplementation {
	readonly component: ComponentType<PaneProps>;
	/** The tab's icon; `status` lets a kind change its shape (the tab colours it by status). */
	readonly icon?: ComponentType<{ className?: string; iconKey?: string; status?: PaneStatus }>;
	/** Live display titles for panes of this kind, shown in place of their saved `pane.title`. */
	readonly title?: PaneTitleSource;
	/** Opt into the tab's rename dialog. The kind owns persistence of the new title. */
	readonly rename?: {
		readonly label: string;
		save(workSessionId: string, pane: Pane, title: string): Promise<void>;
	};
	/**
	 * Asked before the person closes one of its panes (unsaved changes);
	 * false keeps it open. Closing fails open: a guard that rejects closes it.
	 */
	readonly canClose?: (input: {
		readonly workSessionId: string;
		readonly pane: Pane;
	}) => Promise<boolean>;
	/**
	 * Called when the person shows they mean to open a work session holding
	 * one of its panes (they rest the pointer on its row): load ahead what the
	 * pane would load once shown, so opening is instant. Best effort and
	 * possibly repeated; the work session may never open.
	 */
	readonly prefetch?: (input: PanePrefetchInput) => void;
	/**
	 * The absolute path of the file one of its panes shows, if any: what the
	 * tab menu's "Copy path" copies. Without it, a pane that opened a
	 * `kilo.work-sessions/file` object uses that file's path.
	 */
	readonly path?: (pane: Pane) => string | undefined;
}

export interface PanePrefetchInput {
	readonly workSession: WorkSession;
	readonly pane: Pane;
	/** Every pane in the work session, in order. */
	readonly panes: readonly Pane[];
}

/**
 * A kind of pane a work session can hold: terminal, agent, browser… The
 * kind's id is its contribution key (`kilo.terminal/terminal`).
 */
export const PaneKind = defineExtensionPoint({
	id: "kilo.work-sessions/pane-kind",
	kind: "additive",
	description: "A kind of pane a work session can hold.",
	metadata: paneKindMetadataSchema,
	// Listed without one, so main applies a kind's manifest rules and a kind whose
	// plugin fails to load still names its panes.
	implementation: implementation<PaneImplementation>("renderer", { required: false }),
});
