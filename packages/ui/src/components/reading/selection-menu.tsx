import { useEffect, useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { useFocusLayer, useFocusPortalContainer } from "./focus-context";

export interface SelectionMenuProps {
	/** The selection's box in the viewport. */
	readonly anchor: DOMRect;
	/** The action buttons (and dividers) the surface contributes. */
	readonly children: ReactNode;
	readonly onDismiss: () => void;
	readonly qaId?: string;
}

const GAP = 8;
const EDGE = 8;

/**
 * The small floating toolbar next to selected text: 34px high with a 9px
 * radius, above the selection (below it near the top of the window), centered
 * and clamped to the window. Its action buttons scroll horizontally inside the
 * toolbar when there are many or their labels are long, so the toolbar itself
 * never runs off-screen. Escape and a press elsewhere dismiss it. Inside the
 * Focus reader it portals into the reader to take its theme.
 */
export const SelectionMenu: FC<SelectionMenuProps> = ({
	anchor,
	children,
	onDismiss,
	qaId = "selection-menu",
}) => {
	const ref = useRef<HTMLDivElement>(null);
	const container = useFocusPortalContainer();
	const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
	useFocusLayer(true);
	const latest = useLatestRef(onDismiss);

	useLayoutEffect(() => {
		const menu = ref.current;
		if (!menu) return;
		const place = () => {
			const { width, height } = menu.getBoundingClientRect();
			const above = anchor.top - height - GAP;
			const top = above >= EDGE ? above : anchor.bottom + GAP;
			const left = Math.min(
				Math.max(EDGE, anchor.left + anchor.width / 2 - width / 2),
				Math.max(EDGE, window.innerWidth - width - EDGE),
			);
			setPosition((current) =>
				current?.top === top && current.left === left ? current : { top, left },
			);
		};
		place();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(place);
		observer.observe(menu);
		return () => observer.disconnect();
	}, [anchor]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			latest.current();
		};
		const onDown = (event: PointerEvent) => {
			if (!ref.current?.contains(event.target as Node)) latest.current();
		};
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("pointerdown", onDown, true);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("pointerdown", onDown, true);
		};
	}, [latest]);

	return createPortal(
		<div
			ref={ref}
			role="toolbar"
			aria-label="Selection"
			data-qa-id={qaId}
			className={cn(
				"bg-popover text-popover-foreground border-border-subtle fixed z-50 flex h-[34px] max-w-[calc(100vw-16px)] items-center rounded-[9px] border px-1 shadow-lg",
				position ? "visible" : "invisible",
			)}
			style={position ?? { top: 0, left: 0 }}
			onPointerDown={(event) => event.preventDefault()}
		>
			<div className="flex min-w-0 [scrollbar-width:none] items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden">
				{children}
			</div>
		</div>,
		container ?? document.body,
	);
};
