import {
	clamp,
	findGroup,
	findPaneGroup,
	getPaneColumns,
	PANE_MIN_WIDTH,
	setActivePane,
	type PaneDescriptor,
	type PaneGroup,
	type PaneLayout,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { DESKTOP_ARRANGEMENT_ID } from "../contracts";

export type WindowFrame = {
	x: number;
	y: number;
	width: number;
	height: number;
	zIndex: number;
	minimized?: boolean;
	minimizedOrder?: number;
};

export type DesktopViewport = {
	readonly width: number;
	readonly height: number;
};

export type WindowResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export type MinimizedDockSlot = {
	readonly right: number;
	readonly bottom: number;
	readonly width: number;
	readonly column: number;
	readonly row: number;
	readonly zIndex: number;
};

export const DESKTOP_PADDING = 12;
export const DESKTOP_GAP = 12;
export const DESKTOP_CASCADE_STEP = 28;
export const DESKTOP_WINDOW_MIN_HEIGHT = 180;
export const DESKTOP_TITLEBAR_HEIGHT = 40;
export const DESKTOP_MIN_VISIBLE_X = 120;
export const DESKTOP_PINNED_Z_BASE = 1000;
export const DESKTOP_DOCK_Z_BASE = 0;
export const DESKTOP_MINIMIZED_WIDTH = 200;
export const DESKTOP_MINIMIZED_GAP = 8;

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function parseWindowFrame(value: unknown): WindowFrame | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (
		!isFiniteNumber(record.x) ||
		!isFiniteNumber(record.y) ||
		!isFiniteNumber(record.width) ||
		record.width <= 0 ||
		!isFiniteNumber(record.height) ||
		record.height <= 0 ||
		!isFiniteNumber(record.zIndex) ||
		record.zIndex < 0
	) {
		return null;
	}
	const frame: WindowFrame = {
		x: record.x,
		y: record.y,
		width: record.width,
		height: record.height,
		zIndex: record.zIndex,
	};
	if (record.minimized === true) {
		frame.minimized = true;
		if (isFiniteNumber(record.minimizedOrder) && record.minimizedOrder >= 0) {
			frame.minimizedOrder = record.minimizedOrder;
		}
	}
	return frame;
}

/** Reads and validates stored desktop window frames for known groups from `layout.arrangementData`. */
export function readDesktopFrames(layout: PaneLayout): Record<string, WindowFrame> {
	const rawData = layout.arrangementData?.[DESKTOP_ARRANGEMENT_ID];
	if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) return {};
	const rawFrames = (rawData as Record<string, unknown>).frames;
	if (!rawFrames || typeof rawFrames !== "object" || Array.isArray(rawFrames)) return {};
	const known = new Set(layout.groups.map((group) => group.id));
	const frames: Record<string, WindowFrame> = {};
	for (const [id, entry] of Object.entries(rawFrames as Record<string, unknown>)) {
		if (!known.has(id)) continue;
		const parsed = parseWindowFrame(entry);
		if (parsed) frames[id] = parsed;
	}
	return frames;
}

/** Returns a copy of `layout` with desktop frames stored under `layout.arrangementData`. */
export function writeDesktopFrames(
	layout: PaneLayout,
	frames: Readonly<Record<string, WindowFrame>>,
): PaneLayout {
	const known = new Set(layout.groups.map((group) => group.id));
	const pruned: Record<string, WindowFrame> = {};
	for (const [id, frame] of Object.entries(frames)) {
		if (known.has(id)) pruned[id] = frame;
	}
	return {
		...layout,
		arrangementData: {
			...layout.arrangementData,
			[DESKTOP_ARRANGEMENT_ID]: { frames: pruned },
		},
	};
}

function validViewport(viewport: DesktopViewport): DesktopViewport {
	return {
		width: Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 960,
		height: Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 640,
	};
}

function clampPosition(
	frame: WindowFrame,
	viewport: DesktopViewport,
): Pick<WindowFrame, "x" | "y"> {
	const effectiveWidth = frame.minimized ? Math.min(220, frame.width) : frame.width;
	const visibleX = Math.min(DESKTOP_MIN_VISIBLE_X, Math.max(40, effectiveWidth));
	const minX = frame.minimized ? 0 : -frame.width + visibleX;
	const maxX = Math.max(minX, viewport.width - visibleX);
	const maxY = Math.max(0, viewport.height - DESKTOP_TITLEBAR_HEIGHT);
	return {
		x: Math.round(clamp(frame.x, minX, maxX)),
		y: Math.round(clamp(frame.y, 0, maxY)),
	};
}

function clampFrameToViewport(
	frame: WindowFrame,
	minWidth: number,
	viewport: DesktopViewport,
): WindowFrame {
	const width = Math.max(minWidth, Math.round(frame.width));
	const height = Math.max(DESKTOP_WINDOW_MIN_HEIGHT, Math.round(frame.height));
	const pos = clampPosition({ ...frame, width, height }, viewport);
	return { ...frame, ...pos, width, height };
}

function normalizeZOrder(
	groups: readonly PaneGroup[],
	frames: Readonly<Record<string, WindowFrame>>,
	promoteGroupId?: string,
): Record<string, WindowFrame> {
	const unpinned: PaneGroup[] = [];
	const pinned: PaneGroup[] = [];
	for (const group of groups) {
		if (!frames[group.id]) continue;
		if (group.pinned) pinned.push(group);
		else unpinned.push(group);
	}
	const sortBand = (band: PaneGroup[]) =>
		[...band].sort((a, b) => {
			if (a.id === promoteGroupId) return 1;
			if (b.id === promoteGroupId) return -1;
			return (frames[a.id]?.zIndex ?? 0) - (frames[b.id]?.zIndex ?? 0);
		});

	const next: Record<string, WindowFrame> = {};
	for (const [index, group] of sortBand(unpinned).entries()) {
		next[group.id] = { ...frames[group.id]!, zIndex: index + 1 };
	}
	for (const [index, group] of sortBand(pinned).entries()) {
		next[group.id] = { ...frames[group.id]!, zIndex: DESKTOP_PINNED_Z_BASE + index + 1 };
	}
	return next;
}

function defaultWindowSize(group: PaneGroup, viewport: DesktopViewport) {
	const usableWidth = Math.max(group.minWidth, viewport.width - DESKTOP_PADDING * 2);
	const usableHeight = Math.max(DESKTOP_WINDOW_MIN_HEIGHT, viewport.height - DESKTOP_PADDING * 2);
	const width = Math.round(clamp(group.preferredWidth, group.minWidth, usableWidth));
	const height = Math.round(
		clamp(Math.round(viewport.height * 0.72), DESKTOP_WINDOW_MIN_HEIGHT, usableHeight),
	);
	return { width, height };
}

function seedAllFromColumns(
	layout: PaneLayout,
	viewport: DesktopViewport,
): Record<string, WindowFrame> {
	const columns = getPaneColumns(layout.groups, layout.sizes);
	const usableWidth = Math.max(0, viewport.width - DESKTOP_PADDING * 2);
	const usableHeight = Math.max(DESKTOP_WINDOW_MIN_HEIGHT, viewport.height - DESKTOP_PADDING * 2);
	const totalGaps = Math.max(0, columns.length - 1) * DESKTOP_GAP;
	const minRequiredWidth =
		columns.reduce((sum, column) => sum + Math.max(PANE_MIN_WIDTH, column.minWidth), 0) + totalGaps;

	const frames: Record<string, WindowFrame> = {};
	const activeGroup = findPaneGroup(layout, layout.activePaneId);

	if (columns.length > 0 && minRequiredWidth <= usableWidth) {
		const totalWeight = columns.reduce((sum, column) => sum + column.width, 0);
		let cursorX = DESKTOP_PADDING;
		let remainingWidth = usableWidth - totalGaps;
		let remainingWeight = totalWeight;
		let z = 1;

		for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
			const column = columns[columnIndex]!;
			const columnWidth =
				columnIndex === columns.length - 1 || remainingWeight <= 0
					? remainingWidth
					: Math.max(
							column.minWidth,
							Math.floor((remainingWidth * column.width) / remainingWeight),
						);
			remainingWidth -= columnWidth;
			remainingWeight -= column.width;

			const stackGaps = Math.max(0, column.groups.length - 1) * DESKTOP_GAP;
			const stackHeight = Math.max(DESKTOP_WINDOW_MIN_HEIGHT, usableHeight - stackGaps);
			const totalStackWeight = column.groups.reduce(
				(sum, group) => sum + (group.stackWeight ?? 1),
				0,
			);
			let cursorY = DESKTOP_PADDING;
			let remainingHeight = stackHeight;
			let remainingStackWeight = totalStackWeight;

			for (let groupIndex = 0; groupIndex < column.groups.length; groupIndex += 1) {
				const group = column.groups[groupIndex]!;
				const weight = group.stackWeight ?? 1;
				const height =
					groupIndex === column.groups.length - 1 || remainingStackWeight <= 0
						? remainingHeight
						: Math.max(
								DESKTOP_WINDOW_MIN_HEIGHT,
								Math.floor((remainingHeight * weight) / remainingStackWeight),
							);
				remainingHeight -= height;
				remainingStackWeight -= weight;

				frames[group.id] = {
					x: Math.round(cursorX),
					y: Math.round(cursorY),
					width: Math.max(group.minWidth, Math.round(columnWidth)),
					height: Math.max(DESKTOP_WINDOW_MIN_HEIGHT, Math.round(height)),
					zIndex: z,
				};
				z += 1;
				cursorY += height + DESKTOP_GAP;
			}
			cursorX += columnWidth + DESKTOP_GAP;
		}
	} else {
		// Too many columns to fit side-by-side cleanly: cascade from top-left.
		let z = 1;
		for (let index = 0; index < layout.groups.length; index += 1) {
			const group = layout.groups[index]!;
			const { width, height } = defaultWindowSize(group, viewport);
			const maxOffsetX = Math.max(0, viewport.width - width - DESKTOP_PADDING);
			const maxOffsetY = Math.max(0, viewport.height - height - DESKTOP_PADDING);
			const rawX = DESKTOP_PADDING + index * DESKTOP_CASCADE_STEP;
			const rawY = DESKTOP_PADDING + index * DESKTOP_CASCADE_STEP;
			const x =
				maxOffsetX > 0
					? DESKTOP_PADDING + ((rawX - DESKTOP_PADDING) % maxOffsetX)
					: DESKTOP_PADDING;
			const y =
				maxOffsetY > 0
					? DESKTOP_PADDING + ((rawY - DESKTOP_PADDING) % maxOffsetY)
					: DESKTOP_PADDING;
			frames[group.id] = { x: Math.round(x), y: Math.round(y), width, height, zIndex: z };
			z += 1;
		}
	}

	return normalizeZOrder(layout.groups, frames, activeGroup?.id);
}

function highestFramedAnchor(
	layout: PaneLayout,
	frames: Readonly<Record<string, WindowFrame>>,
): WindowFrame | undefined {
	const activeGroup = findPaneGroup(layout, layout.activePaneId);
	if (activeGroup && frames[activeGroup.id]) return frames[activeGroup.id];
	let best: WindowFrame | undefined;
	for (const group of layout.groups) {
		const frame = frames[group.id];
		if (frame && (!best || frame.zIndex > best.zIndex)) best = frame;
	}
	return best;
}

function placeNewWindow(
	group: PaneGroup,
	anchor: WindowFrame | undefined,
	viewport: DesktopViewport,
	zIndex: number,
): WindowFrame {
	const { width, height } = defaultWindowSize(group, viewport);
	if (!anchor) {
		return { x: DESKTOP_PADDING, y: DESKTOP_PADDING, width, height, zIndex };
	}

	const besideX = anchor.x + anchor.width + DESKTOP_GAP;
	if (besideX + width <= viewport.width - DESKTOP_PADDING) {
		const y = Math.round(
			clamp(
				anchor.y,
				DESKTOP_PADDING,
				Math.max(DESKTOP_PADDING, viewport.height - height - DESKTOP_PADDING),
			),
		);
		return { x: Math.round(besideX), y, width, height, zIndex };
	}

	const cascadeX = anchor.x + DESKTOP_CASCADE_STEP;
	const cascadeY = anchor.y + DESKTOP_CASCADE_STEP;
	const fitsX = cascadeX + width <= viewport.width - DESKTOP_PADDING;
	const fitsY = cascadeY + height <= viewport.height - DESKTOP_PADDING;
	return {
		x: Math.round(fitsX ? cascadeX : DESKTOP_PADDING),
		y: Math.round(fitsY ? cascadeY : DESKTOP_PADDING),
		width,
		height,
		zIndex,
	};
}

/**
 * Ensures every group in `layout` has a desktop `WindowFrame`. On first entry
 * (when no group has a frame), mirrors existing columns/stacks or cascades if
 * columns would squeeze below minimum width. When adding new groups to an
 * existing desktop, places beside the anchor window when room permits, else
 * cascades.
 */
export function seedDesktopFrames(layout: PaneLayout, viewportInput: DesktopViewport): PaneLayout {
	if (layout.groups.length === 0) return layout;
	const viewport = validViewport(viewportInput);
	const existing = readDesktopFrames(layout);
	const knownExistingCount = layout.groups.filter((group) => Boolean(existing[group.id])).length;

	if (knownExistingCount === layout.groups.length) {
		return writeDesktopFrames(layout, normalizeZOrder(layout.groups, existing));
	}

	if (knownExistingCount === 0) {
		return writeDesktopFrames(layout, seedAllFromColumns(layout, viewport));
	}

	const next: Record<string, WindowFrame> = {};
	for (const group of layout.groups) {
		if (existing[group.id]) next[group.id] = existing[group.id]!;
	}
	let maxZ = Object.values(next).reduce((best, frame) => Math.max(best, frame.zIndex), 0);
	let anchor = highestFramedAnchor(layout, next);
	let lastAddedGroupId: string | undefined;

	for (const group of layout.groups) {
		if (next[group.id]) continue;
		maxZ += 1;
		const placed = placeNewWindow(group, anchor, viewport, maxZ);
		next[group.id] = placed;
		anchor = placed;
		lastAddedGroupId = group.id;
	}

	return writeDesktopFrames(layout, normalizeZOrder(layout.groups, next, lastAddedGroupId));
}

/** Pure read helper: returns guaranteed, clamped, z-ordered frames for every group. */
export function resolveDesktopFrames(
	layout: PaneLayout,
	viewportInput: DesktopViewport,
): Record<string, WindowFrame> {
	if (layout.groups.length === 0) return {};
	const viewport = validViewport(viewportInput);
	const seeded = seedDesktopFrames(layout, viewport);
	const frames = readDesktopFrames(seeded);
	const clamped: Record<string, WindowFrame> = {};
	for (const group of seeded.groups) {
		const frame = frames[group.id];
		if (!frame) continue;
		clamped[group.id] = clampFrameToViewport(frame, group.minWidth, viewport);
	}
	return normalizeZOrder(seeded.groups, clamped);
}

/** Moves a desktop window, clamping so its titlebar stays reachable inside the viewport. */
export function moveWindowFrame(
	layout: PaneLayout,
	groupId: string,
	x: number,
	y: number,
	viewportInput: DesktopViewport,
): PaneLayout {
	if (!Number.isFinite(x) || !Number.isFinite(y)) return layout;
	const group = findGroup(layout, groupId);
	if (!group) return layout;
	const viewport = validViewport(viewportInput);
	const frames = resolveDesktopFrames(layout, viewport);
	const current = frames[group.id];
	if (!current) return layout;
	const pos = clampPosition({ ...current, x, y }, viewport);
	const stored = readDesktopFrames(layout);
	if (pos.x === current.x && pos.y === current.y && stored[group.id]) return layout;
	return writeDesktopFrames(layout, {
		...frames,
		[group.id]: { ...current, ...pos },
	});
}

/** Resizes a desktop window from any of the 8 edges/corners, enforcing minimum dimensions and viewport bounds. */
export function resizeWindowFrame(
	layout: PaneLayout,
	groupId: string,
	edge: WindowResizeEdge,
	deltaX: number,
	deltaY: number,
	viewportInput: DesktopViewport,
): PaneLayout {
	if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return layout;
	const group = findGroup(layout, groupId);
	if (!group) return layout;
	const viewport = validViewport(viewportInput);
	const frames = resolveDesktopFrames(layout, viewport);
	const current = frames[group.id];
	if (!current) return layout;

	const minWidth = Math.max(PANE_MIN_WIDTH, group.minWidth);
	const minHeight = DESKTOP_WINDOW_MIN_HEIGHT;
	let { x, y, width, height } = current;
	const right = x + width;
	const bottom = y + height;

	if (edge.includes("e")) {
		const maxRight = Math.max(x + minWidth, viewport.width);
		width = clamp(width + deltaX, minWidth, maxRight - x);
	}
	if (edge.includes("w")) {
		const nextX = clamp(x + deltaX, 0, right - minWidth);
		width = right - nextX;
		x = nextX;
	}
	if (edge.includes("s")) {
		const maxBottom = Math.max(y + minHeight, viewport.height);
		height = clamp(height + deltaY, minHeight, maxBottom - y);
	}
	if (edge.includes("n")) {
		const nextY = clamp(y + deltaY, 0, bottom - minHeight);
		height = bottom - nextY;
		y = nextY;
	}

	const nextFrame: WindowFrame = {
		...current,
		x: Math.round(x),
		y: Math.round(y),
		width: Math.round(width),
		height: Math.round(height),
	};
	return writeDesktopFrames(layout, {
		...frames,
		[group.id]: nextFrame,
	});
}

/** Raises `groupId` to the front of its z-band (pinned or unpinned) and activates its shown pane when visible. */
export function raiseWindowFrame(layout: PaneLayout, groupId: string): PaneLayout {
	const group = findGroup(layout, groupId);
	if (!group) return layout;
	const frames = readDesktopFrames(layout);
	const current = frames[group.id];
	const base = current?.minimized ? layout : setActivePane(layout, group.activePaneId);
	if (Object.keys(frames).length === 0) return base;
	return writeDesktopFrames(base, normalizeZOrder(base.groups, frames, group.id));
}

/**
 * Lays out minimized windows as a bottom-up stack anchored to the bottom-right corner
 * (oldest on the floor, newest on top), wrapping leftward into additional columns when
 * viewport height fills up. Anchored by `right` and `bottom` so the stack stays pinned
 * to the bottom-right corner across window resizes.
 */
export function resolveMinimizedDockSlots(
	layout: PaneLayout,
	frames: Readonly<Record<string, WindowFrame>>,
	viewportInput: DesktopViewport,
): Record<string, MinimizedDockSlot> {
	const minimizedGroups = layout.groups
		.filter((group) => Boolean(frames[group.id]?.minimized))
		.sort((a, b) => (frames[a.id]?.minimizedOrder ?? 0) - (frames[b.id]?.minimizedOrder ?? 0));
	if (minimizedGroups.length === 0) return {};

	const viewport = validViewport(viewportInput);
	const usableHeight = Math.max(DESKTOP_TITLEBAR_HEIGHT, viewport.height - DESKTOP_PADDING * 2);
	const slotStepY = DESKTOP_TITLEBAR_HEIGHT + DESKTOP_MINIMIZED_GAP;
	const rowsPerColumn = Math.max(1, Math.floor((usableHeight + DESKTOP_MINIMIZED_GAP) / slotStepY));
	const slotWidth = Math.min(
		DESKTOP_MINIMIZED_WIDTH,
		Math.max(140, viewport.width - DESKTOP_PADDING * 2),
	);
	const slotStepX = slotWidth + DESKTOP_MINIMIZED_GAP;
	const maxRight = Math.max(DESKTOP_PADDING, viewport.width - slotWidth - DESKTOP_PADDING);

	const slots: Record<string, MinimizedDockSlot> = {};
	for (const [index, group] of minimizedGroups.entries()) {
		const column = Math.floor(index / rowsPerColumn);
		const row = index % rowsPerColumn;
		const right = Math.round(Math.min(DESKTOP_PADDING + column * slotStepX, maxRight));
		const bottom = Math.round(DESKTOP_PADDING + row * slotStepY);
		slots[group.id] = {
			right,
			bottom,
			width: Math.round(slotWidth),
			column,
			row,
			zIndex: DESKTOP_DOCK_Z_BASE,
		};
	}
	return slots;
}

/** Toggles whether `groupId` is minimized to the right-hand dock column on the desktop canvas. */
export function toggleWindowMinimized(
	layout: PaneLayout,
	groupId: string,
	viewportInput: DesktopViewport,
): PaneLayout {
	const group = findGroup(layout, groupId);
	if (!group) return layout;
	const viewport = validViewport(viewportInput);
	const frames = resolveDesktopFrames(layout, viewport);
	const current = frames[group.id];
	if (!current) return layout;

	if (current.minimized) {
		const maxX = Math.max(0, viewport.width - current.width);
		const maxY = Math.max(0, viewport.height - current.height);
		const restoredFrame: WindowFrame = {
			x: Math.round(clamp(current.x, 0, maxX)),
			y: Math.round(clamp(current.y, 0, maxY)),
			width: current.width,
			height: current.height,
			zIndex: current.zIndex,
		};
		return raiseWindowFrame(
			writeDesktopFrames(layout, { ...frames, [group.id]: restoredFrame }),
			group.id,
		);
	}

	let maxMinimizedOrder = 0;
	for (const frame of Object.values(frames)) {
		if (frame.minimized && frame.minimizedOrder !== undefined) {
			maxMinimizedOrder = Math.max(maxMinimizedOrder, frame.minimizedOrder);
		}
	}

	const nextFrames: Record<string, WindowFrame> = {
		...frames,
		[group.id]: { ...current, minimized: true, minimizedOrder: maxMinimizedOrder + 1 },
	};
	let next = writeDesktopFrames(layout, nextFrames);
	if (findPaneGroup(next, next.activePaneId)?.id === group.id) {
		let topVisible: PaneGroup | undefined;
		let topZ = -1;
		for (const candidate of next.groups) {
			if (candidate.id === group.id) continue;
			const frame = nextFrames[candidate.id];
			if (!frame || frame.minimized) continue;
			if (frame.zIndex > topZ) {
				topZ = frame.zIndex;
				topVisible = candidate;
			}
		}
		if (topVisible) {
			next = setActivePane(next, topVisible.activePaneId);
		}
	}
	return next;
}

/** Clamps all stored frames so they remain reachable after the viewport shrinks. */
export function clampDesktopFrames(layout: PaneLayout, viewportInput: DesktopViewport): PaneLayout {
	const existing = readDesktopFrames(layout);
	if (Object.keys(existing).length === 0 || layout.groups.length === 0) return layout;
	const viewport = validViewport(viewportInput);
	const next: Record<string, WindowFrame> = {};
	for (const group of layout.groups) {
		const frame = existing[group.id];
		if (!frame) continue;
		next[group.id] = clampFrameToViewport(frame, group.minWidth, viewport);
	}
	return writeDesktopFrames(layout, normalizeZOrder(layout.groups, next));
}

function uniqueGroupId(existing: ReadonlySet<string>, base: string): string {
	if (!existing.has(base)) return base;
	let instance = 2;
	while (existing.has(`${base}-${instance}`)) instance += 1;
	return `${base}-${instance}`;
}

/**
 * Detaches `paneId` from a multi-tab window into a new floating window positioned
 * at `target`, raising it to the front. If `paneId` is already alone in its group,
 * moves and raises that group instead.
 */
export function detachPaneToWindow(
	layout: PaneLayout,
	paneId: string,
	target: {
		readonly x: number;
		readonly y: number;
		readonly width?: number;
		readonly height?: number;
	},
	viewportInput: DesktopViewport,
): PaneLayout {
	const source = findPaneGroup(layout, paneId);
	if (!source) return layout;
	const viewport = validViewport(viewportInput);

	if (source.tabs.length <= 1) {
		const moved = moveWindowFrame(layout, source.id, target.x, target.y, viewport);
		return raiseWindowFrame(moved, source.id);
	}

	const pane: PaneDescriptor = source.tabs.find((entry) => entry.id === paneId)!;
	const paneIndex = source.tabs.findIndex((entry) => entry.id === paneId);
	const remainingTabs = source.tabs.filter((entry) => entry.id !== paneId);
	const sourceActive =
		source.activePaneId === paneId
			? (remainingTabs[Math.min(paneIndex, remainingTabs.length - 1)]?.id ?? remainingTabs[0]!.id)
			: source.activePaneId;

	const ids = new Set(layout.groups.map((group) => group.id));
	const newGroupId = uniqueGroupId(ids, `group:${pane.id}`);
	const existingFrames = resolveDesktopFrames(layout, viewport);
	const sourceFrame = existingFrames[source.id];
	const fallbackSize = defaultWindowSize(source, viewport);
	const width = Math.max(
		source.minWidth,
		Math.round(target.width ?? sourceFrame?.width ?? fallbackSize.width),
	);
	const height = Math.max(
		DESKTOP_WINDOW_MIN_HEIGHT,
		Math.round(target.height ?? sourceFrame?.height ?? fallbackSize.height),
	);

	const newGroup: PaneGroup = {
		id: newGroupId,
		tabs: [pane],
		activePaneId: pane.id,
		preferredWidth: width,
		minWidth: source.minWidth,
		pinned: false,
	};

	const groups = layout.groups.map((group) =>
		group.id === source.id ? { ...group, tabs: remainingTabs, activePaneId: sourceActive } : group,
	);
	groups.push(newGroup);

	const rawFrame: WindowFrame = {
		x: target.x,
		y: target.y,
		width,
		height,
		zIndex: Number.MAX_SAFE_INTEGER,
	};
	const clampedFrame = clampFrameToViewport(rawFrame, newGroup.minWidth, viewport);
	const nextFrames = normalizeZOrder(
		groups,
		{ ...existingFrames, [newGroupId]: clampedFrame },
		newGroupId,
	);

	return writeDesktopFrames({ ...layout, groups, activePaneId: pane.id }, nextFrames);
}

/**
 * Captures sanitized desktop window frames for surviving groups, keyed by their
 * template group ids. Returns undefined when no surviving group has a stored frame.
 */
export function captureDesktopTemplateData(
	layout: PaneLayout,
	groupIdMap: ReadonlyMap<string, string>,
): { frames: Record<string, WindowFrame> } | undefined {
	const existing = readDesktopFrames(layout);
	const survivingGroups: PaneGroup[] = [];
	const survivingFrames: Record<string, WindowFrame> = {};
	for (const group of layout.groups) {
		const templateId = groupIdMap.get(group.id);
		const frame = existing[group.id];
		if (!templateId || !frame) continue;
		survivingGroups.push(group);
		survivingFrames[group.id] = frame;
	}
	if (survivingGroups.length === 0) return undefined;
	const normalized = normalizeZOrder(survivingGroups, survivingFrames);
	const frames: Record<string, WindowFrame> = {};
	for (const group of survivingGroups) {
		const templateId = groupIdMap.get(group.id)!;
		const frame = normalized[group.id]!;
		frames[templateId] = {
			x: frame.x,
			y: frame.y,
			width: frame.width,
			height: frame.height,
			zIndex: frame.zIndex,
			...(frame.minimized ? { minimized: true } : {}),
			...(frame.minimized && frame.minimizedOrder !== undefined
				? { minimizedOrder: frame.minimizedOrder }
				: {}),
		};
	}
	return { frames };
}

/**
 * Restores desktop window frames from a saved layout template onto the built
 * layout's group ids, leaving any unmapped extra groups unframed for seeding.
 */
export function restoreDesktopTemplateData(
	data: unknown,
	layout: PaneLayout,
	groupIdMap: ReadonlyMap<string, string>,
): PaneLayout {
	if (!data || typeof data !== "object" || Array.isArray(data)) return layout;
	const rawFrames = (data as Record<string, unknown>).frames;
	if (!rawFrames || typeof rawFrames !== "object" || Array.isArray(rawFrames)) return layout;
	const known = new Set(layout.groups.map((group) => group.id));
	const frames: Record<string, WindowFrame> = {};
	for (const [templateId, entry] of Object.entries(rawFrames as Record<string, unknown>)) {
		const builtId = groupIdMap.get(templateId);
		if (!builtId || !known.has(builtId)) continue;
		const parsed = parseWindowFrame(entry);
		if (parsed) frames[builtId] = parsed;
	}
	if (Object.keys(frames).length === 0) return layout;
	return writeDesktopFrames(layout, normalizeZOrder(layout.groups, frames));
}
