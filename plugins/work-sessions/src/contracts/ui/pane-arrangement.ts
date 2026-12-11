import type { ComponentType, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";
import type { PaneDescriptor, PaneLayout } from "@kilo-desktop/pane-layout";

export {
	addPane,
	clamp,
	createLayout,
	descriptor,
	findGroup,
	findPaneGroup,
	getPaneColumns,
	moveGroup,
	movePaneToGroup,
	PANE_MIN_WIDTH,
	parseLayoutJson,
	removePane,
	serializeLayout,
	setActivePane,
	togglePin,
	type PaneColumn,
	type PaneDescriptor,
	type PaneGroup,
	type PaneLayout,
} from "@kilo-desktop/pane-layout";

import { paneArrangementSchema, type PaneStatus } from "../model/panes";

/** Manifest metadata for a `kilo.work-sessions/pane-arrangement` contribution. */
export const paneArrangementMetadataSchema = z.object({
	/** Short label for the mode toggle button and tooltips (e.g. "Carousel", "Desktop"). */
	title: z.string().min(1),
	/** Shown in the header button tooltip while this arrangement is active. */
	activeHint: z.string().optional(),
	/** Ordering in the session header (lower comes first). */
	order: z.number().default(100),
	/**
	 * Marks the fallback default arrangement. Not shown as a toggle button in
	 * the session header; toggling another mode off returns to it.
	 */
	isDefault: z.boolean().default(false),
	/**
	 * Persisted arrangement identifier stored in `WorkSessionPanes.arrangement`
	 * when different from the contribution's qualified key (used by built-ins
	 * `"tiles"` and `"carousel"` for backwards compatibility).
	 */
	arrangementId: paneArrangementSchema.optional(),
	/** Stable `data-qa-id` override for the header mode toggle button. */
	qaId: z.string().min(1).optional(),
	/** Stable `data-qa-id` override for the header mode icon. */
	iconQaId: z.string().min(1).optional(),
	/** Stable `data-qa-id` override for the header tooltip content. */
	hintQaId: z.string().min(1).optional(),
});
export type PaneArrangementMetadata = z.output<typeof paneArrangementMetadataSchema>;

/** Resolves the persisted arrangement id for a `PaneArrangement` contribution. */
export function arrangementIdOf(entry: {
	readonly key: string;
	readonly metadata: PaneArrangementMetadata;
}): string {
	return entry.metadata.arrangementId ?? entry.key;
}

/** Options when an arrangement renders a group's host-owned `PaneTabStrip`. */
export interface PaneArrangementGroupTabStripOptions {
	readonly active: boolean;
	readonly selectedPaneId: string;
	readonly showPinned?: boolean;
	readonly onPin?: () => void;
	readonly onActivateGroup?: () => void;
	readonly onSelectPane?: (paneId: string) => void;
	readonly onGroupPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
	readonly onGroupDoubleClick?: () => void;
	/**
	 * Called in `"floating"` drag mode when a tab is dropped onto empty surface space
	 * outside its own group. `point` is relative to the top-left of the arrangement's
	 * `[data-pane-arrangement-surface]` element, falling back to the canvas root when absent.
	 */
	readonly onDetachPane?: (paneId: string, point: { x: number; y: number }) => void;
}

/** Options when an arrangement renders a group's host-owned pane body (`PaneContentMount`-backed). */
export interface PaneArrangementGroupBodyOptions {
	readonly active: boolean;
	readonly selectedPaneId: string;
	readonly interacting?: boolean;
	readonly hidden?: boolean;
	readonly className?: string;
}

/** Display facts for a pane, for compact headers/minimized chips rendered by an arrangement. */
export interface PaneArrangementPaneInfo {
	readonly title: string;
	readonly kind: PaneDescriptor["kind"];
	readonly status?: PaneStatus;
	readonly icon?: ComponentType<{ className?: string; iconKey?: string; status?: PaneStatus }>;
	readonly iconKey?: string;
}

/**
 * Props given to a `kilo.work-sessions/pane-arrangement` component.
 *
 * `kilo.work-sessions` keeps owning `PaneContentMount` (so live terminals,
 * notebooks, and `<webview>` browsers survive mode switches), `PaneTabStrip`,
 * pop-out placeholders, and debounced layout persistence; the arrangement owns
 * how groups are positioned, resized, stacked, or minimized on the canvas.
 */
export interface PaneArrangementProps {
	readonly arrangement: string;
	readonly layout: PaneLayout;
	readonly dockedLayout: PaneLayout;
	readonly activeGroupId: string;
	readonly expandedGroupId?: string;
	readonly canExpand: boolean;
	readonly poppedOutPaneIds?: ReadonlySet<string>;
	readonly onLayoutChange: (layout: PaneLayout) => void;
	readonly onSelectPane: (paneId: string) => void;
	readonly onToggleExpand: (groupId: string, paneId: string) => void;
	readonly onCollapseExpand: () => void;
	/** Renders the host's tab strip (tabs, drag/drop, context menus, "+" launcher, pop-outs) for `groupId`. */
	readonly renderGroupTabStrip: (
		groupId: string,
		options: PaneArrangementGroupTabStripOptions,
	) => ReactNode;
	/** Renders the host's pane body (`PaneHost` + `TabsContent` + `PaneContentTarget`) for `groupId`. */
	readonly renderGroupBody: (
		groupId: string,
		options: PaneArrangementGroupBodyOptions,
	) => ReactNode;
	/** Display metadata (title, icon, status) for a pane, for compact headers or minimized chips. */
	readonly getPaneInfo: (paneId: string) => PaneArrangementPaneInfo | undefined;
	/** Parks live pane portal hosts before structural moves so iframes/webviews never reload. */
	readonly parkPanes: (paneIds: readonly string[]) => void;
	/** Parks every live pane portal host inside `element` before it unmounts. */
	readonly parkDescendants: (element: HTMLElement) => void;
}

export interface PaneArrangementViewport {
	readonly width: number;
	readonly height: number;
}

export interface PaneArrangementImplementation {
	readonly icon: ComponentType<{
		className?: string;
		"data-qa-id"?: string;
		"aria-hidden"?: boolean;
	}>;
	/** Custom canvas renderer; omit for built-in column/carousel rendering handled by `PaneCanvas`. */
	readonly component?: ComponentType<PaneArrangementProps>;
	/** Allows maximizing/restoring even when only a single group is open (default false). */
	readonly canExpandSinglePane?: boolean;
	/**
	 * Drag-and-drop mode for tabs inside this arrangement:
	 * - `"columns"` (default): edge/column splitting, vertical stacking, right-edge drops
	 * - `"floating"`: topmost window hit-testing by paint order (`z-index`, optional numeric
	 *   `data-window-z` fallback on `[data-pane-group-id]` elements), merge-inside only,
	 *   and tear-off onto empty `[data-pane-arrangement-surface]` space
	 */
	readonly dragMode?: "columns" | "floating";
	/** Optional transform after a drop or `move-pane-*` command (e.g. seeding frames for a newly split group). */
	readonly onAfterDrop?: (layout: PaneLayout, viewport: PaneArrangementViewport) => PaneLayout;
	/** Optional transform when focus enters an embedded iframe/webview inside a pane. */
	readonly onFrameFocus?: (
		layout: PaneLayout,
		paneId: string,
		viewport: PaneArrangementViewport,
	) => PaneLayout;
	/**
	 * Captures arrangement-specific template state (sanitized of live pane/group
	 * identities) when saving a layout preset for this arrangement. `groupIdMap`
	 * maps each surviving live `group.id` to its template group id.
	 */
	readonly captureTemplateData?: (
		layout: PaneLayout,
		groupIdMap: ReadonlyMap<string, string>,
	) => unknown;
	/**
	 * Restores arrangement-specific template state onto a layout built from a
	 * preset. `groupIdMap` maps each surviving template group id to its built
	 * `PaneLayout` group id.
	 */
	readonly restoreTemplateData?: (
		data: unknown,
		layout: PaneLayout,
		groupIdMap: ReadonlyMap<string, string>,
	) => PaneLayout;
}

/**
 * How a work session's panes are laid out on the canvas: tiled columns,
 * horizontal carousel, floating desktop windows, etc.
 */
export const PaneArrangement = defineExtensionPoint({
	id: "kilo.work-sessions/pane-arrangement",
	kind: "additive",
	description: "How a work session's panes are laid out on the canvas.",
	metadata: paneArrangementMetadataSchema,
	implementation: implementation<PaneArrangementImplementation>("renderer"),
});
