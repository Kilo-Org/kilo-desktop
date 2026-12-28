import {
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
	type FC,
	type PointerEvent as ReactPointerEvent,
} from "react";

import {
	findGroup,
	setActivePane,
	togglePin,
	type PaneArrangementProps,
	type PaneLayout,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	DESKTOP_BACKGROUNDS,
	useDesktopBackground,
	WORKSPACE_TINT_PROPERTY,
} from "./desktop-background";
import {
	DESKTOP_PINNED_Z_BASE,
	detachPaneToWindow,
	moveWindowFrame,
	raiseWindowFrame,
	readDesktopFrames,
	resizeWindowFrame,
	resolveDesktopFrames,
	resolveMinimizedDockSlots,
	seedDesktopFrames,
	toggleWindowMinimized,
	writeDesktopFrames,
	type DesktopViewport,
	type WindowFrame,
	type WindowResizeEdge,
} from "./desktop-layout";
import { DesktopBackgroundPicker } from "./DesktopBackgroundPicker";
import { DesktopWaves } from "./DesktopWaves";
import { DesktopWindow } from "./DesktopWindow";
import { useWorkspaceTint } from "./use-workspace-tint";

const FALLBACK_VIEWPORT: DesktopViewport = { width: 960, height: 640 };

type ActiveInteraction =
	| {
			readonly kind: "move";
			readonly groupId: string;
			readonly pointerId: number;
			readonly startClientX: number;
			readonly startClientY: number;
			readonly originFrame: WindowFrame;
			readonly previewFrame: WindowFrame;
			readonly threshold: number;
			readonly started: boolean;
			readonly cursor: string;
	  }
	| {
			readonly kind: "resize";
			readonly groupId: string;
			readonly edge: WindowResizeEdge;
			readonly pointerId: number;
			readonly startClientX: number;
			readonly startClientY: number;
			readonly originLayout: PaneLayout;
			readonly previewFrame: WindowFrame;
			readonly started: true;
			readonly cursor: string;
	  };

const EDGE_CURSOR: Record<WindowResizeEdge, string> = {
	n: "ns-resize",
	s: "ns-resize",
	e: "ew-resize",
	w: "ew-resize",
	ne: "nesw-resize",
	sw: "nesw-resize",
	nw: "nwse-resize",
	se: "nwse-resize",
};

function measureViewport(element: HTMLElement | null): DesktopViewport {
	if (!element || element.clientWidth <= 0 || element.clientHeight <= 0) {
		return FALLBACK_VIEWPORT;
	}
	return { width: element.clientWidth, height: element.clientHeight };
}

/** Suppresses the synthetic click that browsers fire right after pointerup on a control button we dragged. */
function suppressTrailingClick() {
	const block = (event: MouseEvent) => {
		event.preventDefault();
		event.stopPropagation();
	};
	window.addEventListener("click", block, { capture: true, once: true });
	window.setTimeout(() => window.removeEventListener("click", block, { capture: true }), 0);
}

export const DesktopCanvas: FC<PaneArrangementProps> = ({
	workSessionId,
	layout,
	dockedLayout,
	activeGroupId,
	expandedGroupId,
	canExpand,
	onLayoutChange,
	onSelectPane,
	onToggleExpand,
	onCollapseExpand,
	renderGroupTabStrip,
	renderGroupBody,
	getPaneInfo,
	parkPanes,
	parkDescendants,
}) => {
	const surfaceRef = useRef<HTMLDivElement>(null);
	const background = useDesktopBackground();
	const workspaceTint = useWorkspaceTint(workSessionId);
	const [viewport, setViewport] = useState<DesktopViewport>(FALLBACK_VIEWPORT);
	const [interaction, setInteraction] = useState<ActiveInteraction | null>(null);

	// Park every live pane portal host before unmounting DesktopCanvas (switching back to tiles/carousel).
	useLayoutEffect(
		() => () => {
			if (surfaceRef.current) parkDescendants(surfaceRef.current);
		},
		[parkDescendants],
	);

	useLayoutEffect(() => {
		const element = surfaceRef.current;
		if (!element) return;
		const sync = () => {
			const measured = measureViewport(element);
			setViewport((previous) =>
				previous.width === measured.width && previous.height === measured.height
					? previous
					: measured,
			);
		};
		sync();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(sync);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const frames = resolveDesktopFrames(dockedLayout, viewport);
	const storedFrames = readDesktopFrames(layout);
	const currentSeeded = () => {
		const liveViewport = measureViewport(surfaceRef.current);
		const seeded = seedDesktopFrames(layout, liveViewport);
		return { seeded, liveViewport };
	};

	const isTopOfBand = (groupId: string): boolean => {
		const group = findGroup(dockedLayout, groupId);
		const frame = frames[groupId];
		if (!group || !frame) return true;
		for (const candidate of dockedLayout.groups) {
			if (candidate.pinned !== group.pinned) continue;
			const candidateFrame = frames[candidate.id];
			if (candidateFrame && candidateFrame.zIndex > frame.zIndex) return false;
		}
		return true;
	};

	const activateWindow = (groupId: string, explicitPaneId?: string) => {
		const group = findGroup(layout, groupId);
		if (!group) return;
		if (frames[groupId]?.minimized) return;
		const paneId = explicitPaneId ?? group.activePaneId;
		const focused = surfaceRef.current?.ownerDocument.activeElement;
		if (
			focused instanceof HTMLElement &&
			(focused.tagName === "IFRAME" || focused.tagName === "WEBVIEW") &&
			focused.closest<HTMLElement>("[data-pane-group-id]")?.dataset.paneGroupId !== groupId
		) {
			focused.blur();
		}
		const needsRaise = !isTopOfBand(groupId) || !storedFrames[groupId];
		const needsSelect = layout.activePaneId !== paneId || group.activePaneId !== paneId;
		if (!needsRaise && !needsSelect) return;
		const { seeded } = currentSeeded();
		const activated = explicitPaneId ? setActivePane(seeded, explicitPaneId) : seeded;
		const raised = raiseWindowFrame(activated, groupId);
		onLayoutChange(raised);
		onSelectPane(paneId);
	};

	// Pane bodies are React-portaled from PaneCanvas via PaneContentMount, so React synthetic
	// events inside pane content bypass DesktopWindow. A native DOM capture listener follows
	// the real DOM tree and catches clicks anywhere inside any background window.
	const onSurfacePointerDown = useEffectEvent((event: PointerEvent) => {
		if (event.button !== 0 || !(event.target instanceof Element)) return;
		const groupId =
			event.target.closest<HTMLElement>("[data-desktop-window]")?.dataset.desktopWindow;
		if (groupId) activateWindow(groupId);
	});

	useEffect(() => {
		const surface = surfaceRef.current;
		if (!surface) return;
		surface.addEventListener("pointerdown", onSurfacePointerDown, { capture: true });
		return () => {
			surface.removeEventListener("pointerdown", onSurfacePointerDown, { capture: true });
		};
	}, []);

	const hasInteraction = interaction !== null;
	const isInteracting = Boolean(interaction?.started);

	const onWindowPointerMove = useEffectEvent((event: PointerEvent) => {
		if (!interaction || interaction.pointerId !== event.pointerId) return;
		const dx = event.clientX - interaction.startClientX;
		const dy = event.clientY - interaction.startClientY;

		if (interaction.kind === "move") {
			if (!interaction.started && Math.hypot(dx, dy) < interaction.threshold) return;
			const liveViewport = measureViewport(surfaceRef.current);
			const base = writeDesktopFrames(layout, {
				...resolveDesktopFrames(layout, liveViewport),
				[interaction.groupId]: interaction.originFrame,
			});
			const moved = moveWindowFrame(
				base,
				interaction.groupId,
				interaction.originFrame.x + dx,
				interaction.originFrame.y + dy,
				liveViewport,
			);
			const previewFrame =
				readDesktopFrames(moved)[interaction.groupId] ?? interaction.previewFrame;
			setInteraction({ ...interaction, started: true, previewFrame });
			return;
		}

		const liveViewport = measureViewport(surfaceRef.current);
		const resized = resizeWindowFrame(
			interaction.originLayout,
			interaction.groupId,
			interaction.edge,
			dx,
			dy,
			liveViewport,
		);
		const previewFrame =
			readDesktopFrames(resized)[interaction.groupId] ?? interaction.previewFrame;
		setInteraction({ ...interaction, previewFrame });
	});

	const onWindowPointerUp = useEffectEvent((event: PointerEvent) => {
		if (!interaction || interaction.pointerId !== event.pointerId) return;
		const wasStarted = interaction.started;
		const hadThreshold = interaction.kind === "move" && interaction.threshold > 0;
		setInteraction(null);
		if (!wasStarted) return;
		if (hadThreshold) suppressTrailingClick();

		const liveViewport = measureViewport(surfaceRef.current);
		const dx = event.clientX - interaction.startClientX;
		const dy = event.clientY - interaction.startClientY;
		if (dx === 0 && dy === 0) return;

		if (interaction.kind === "move") {
			const seeded = seedDesktopFrames(layout, liveViewport);
			const moved = moveWindowFrame(
				seeded,
				interaction.groupId,
				interaction.originFrame.x + dx,
				interaction.originFrame.y + dy,
				liveViewport,
			);
			onLayoutChange(raiseWindowFrame(moved, interaction.groupId));
			return;
		}

		const resized = resizeWindowFrame(
			interaction.originLayout,
			interaction.groupId,
			interaction.edge,
			dx,
			dy,
			liveViewport,
		);
		onLayoutChange(raiseWindowFrame(resized, interaction.groupId));
	});

	useEffect(() => {
		if (!hasInteraction) return;

		const cancel = () => setInteraction(null);
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				cancel();
			}
		};

		window.addEventListener("pointermove", onWindowPointerMove);
		window.addEventListener("pointerup", onWindowPointerUp);
		window.addEventListener("pointercancel", cancel);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("pointermove", onWindowPointerMove);
			window.removeEventListener("pointerup", onWindowPointerUp);
			window.removeEventListener("pointercancel", cancel);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [hasInteraction]);

	const startMove = (
		groupId: string,
		event: ReactPointerEvent<HTMLElement>,
		options?: { threshold?: number },
	) => {
		if (event.button !== 0 || expandedGroupId) return;
		const { seeded, liveViewport } = currentSeeded();
		const currentFrame = resolveDesktopFrames(seeded, liveViewport)[groupId];
		if (!currentFrame) return;
		const threshold = options?.threshold ?? 0;
		if (threshold === 0) event.preventDefault();
		activateWindow(groupId);
		setInteraction({
			kind: "move",
			groupId,
			pointerId: event.pointerId,
			startClientX: event.clientX,
			startClientY: event.clientY,
			originFrame: currentFrame,
			previewFrame: currentFrame,
			threshold,
			started: threshold === 0,
			cursor: "grabbing",
		});
	};

	const startResize = (
		groupId: string,
		edge: WindowResizeEdge,
		event: ReactPointerEvent<HTMLDivElement>,
	) => {
		if (event.button !== 0 || expandedGroupId) return;
		const { seeded, liveViewport } = currentSeeded();
		const resolved = resolveDesktopFrames(seeded, liveViewport);
		const currentFrame = resolved[groupId];
		if (!currentFrame) return;
		event.preventDefault();
		event.stopPropagation();
		activateWindow(groupId);
		const originLayout = writeDesktopFrames(seeded, resolved);
		setInteraction({
			kind: "resize",
			groupId,
			edge,
			pointerId: event.pointerId,
			startClientX: event.clientX,
			startClientY: event.clientY,
			originLayout,
			previewFrame: currentFrame,
			started: true,
			cursor: EDGE_CURSOR[edge],
		});
	};

	const handleDetachPane = (paneId: string, point: { x: number; y: number }) => {
		const { seeded, liveViewport } = currentSeeded();
		parkPanes([paneId]);
		const next = detachPaneToWindow(
			seeded,
			paneId,
			{ x: Math.max(0, point.x - 100), y: Math.max(0, point.y - 18) },
			liveViewport,
		);
		onLayoutChange(next);
		onSelectPane(next.activePaneId);
	};

	const handlePin = (groupId: string) => {
		const { seeded, liveViewport } = currentSeeded();
		const toggled = togglePin(seeded, groupId);
		const normalized = seedDesktopFrames(toggled, liveViewport);
		onLayoutChange(raiseWindowFrame(normalized, groupId));
	};

	const handleToggleMinimized = (groupId: string) => {
		const { seeded, liveViewport } = currentSeeded();
		const wasMinimized = Boolean(frames[groupId]?.minimized);
		if (expandedGroupId && (wasMinimized || expandedGroupId === groupId)) {
			onCollapseExpand();
		}
		const next = toggleWindowMinimized(seeded, groupId, liveViewport);
		onLayoutChange(next);
		if (next.activePaneId && next.activePaneId !== layout.activePaneId) {
			onSelectPane(next.activePaneId);
		}
	};

	const dockSlots = resolveMinimizedDockSlots(dockedLayout, frames, viewport);
	const visibleWindowCount = dockedLayout.groups.filter(
		(group) => !frames[group.id]?.minimized,
	).length;

	return (
		<div
			ref={surfaceRef}
			className="border-border/40 bg-muted/25 relative isolate min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border"
			style={{
				...DESKTOP_BACKGROUNDS[background].style,
				...(workspaceTint ? { [WORKSPACE_TINT_PROPERTY]: workspaceTint } : {}),
			}}
			data-desktop-background={background}
			data-qa-id="chat-pane-desktop-surface"
			data-pane-arrangement-surface=""
			data-desktop-interacting={isInteracting ? "true" : undefined}
		>
			{background === "waves" ? <DesktopWaves /> : null}
			<DesktopBackgroundPicker value={background} />
			{dockedLayout.groups.map((group) => {
				const baseFrame = frames[group.id] ?? {
					x: 12,
					y: 12,
					width: group.preferredWidth,
					height: Math.round(viewport.height * 0.72),
					zIndex: 1,
				};
				const minimized = Boolean(baseFrame.minimized);
				const dockSlot = minimized ? dockSlots[group.id] : undefined;
				const maximized = !minimized && expandedGroupId === group.id;
				const frame =
					interaction?.started && interaction.groupId === group.id
						? { ...interaction.previewFrame, zIndex: baseFrame.zIndex + 50 }
						: maximized
							? { ...baseFrame, zIndex: DESKTOP_PINNED_Z_BASE + 500 }
							: baseFrame;
				const sourceGroup = findGroup(layout, group.id) ?? group;
				const active = !minimized && group.id === activeGroupId;
				const hidden = Boolean(expandedGroupId) && !maximized;
				const paneInfo = getPaneInfo(group.activePaneId);

				return (
					<DesktopWindow
						key={group.id}
						group={sourceGroup}
						selectedPaneId={group.activePaneId}
						frame={frame}
						{...(dockSlot ? { dockSlot } : {})}
						active={active}
						multipleWindows={visibleWindowCount > 1}
						minimized={minimized}
						maximized={maximized}
						hidden={hidden}
						interacting={isInteracting}
						onActivate={() => activateWindow(group.id)}
						onSelectPane={(paneId) => activateWindow(group.id, paneId)}
						onMinimize={() => handleToggleMinimized(group.id)}
						onPin={() => handlePin(group.id)}
						{...(canExpand
							? { onToggleExpand: (paneId: string) => onToggleExpand(group.id, paneId) }
							: {})}
						onStartMove={(event, options) => startMove(group.id, event, options)}
						onStartResize={(edge, event) => startResize(group.id, edge, event)}
						onDetachPane={handleDetachPane}
						renderGroupTabStrip={renderGroupTabStrip}
						renderGroupBody={renderGroupBody}
						{...(paneInfo ? { paneInfo } : {})}
						parkDescendants={parkDescendants}
					/>
				);
			})}
			{isInteracting && interaction ? (
				<div
					className="fixed inset-0 z-[9999]"
					style={{ cursor: interaction.cursor }}
					data-qa-id="chat-pane-desktop-interaction-shield"
					aria-hidden
				/>
			) : null}
		</div>
	);
};
