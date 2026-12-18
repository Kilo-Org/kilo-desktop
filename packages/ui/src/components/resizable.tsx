import {
	useState,
	type ComponentProps,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
} from "react";

import { cn } from "@kilo-desktop/ui/lib/utils";

export function ResizablePanelGroup({ className, children, ...props }: ComponentProps<"div">) {
	return (
		<div
			data-slot="resizable-panel-group"
			className={cn("flex h-full min-h-0 min-w-0", className)}
			{...props}
		>
			{children}
		</div>
	);
}

export function ResizablePanel({
	className,
	style,
	width,
	children,
	...props
}: ComponentProps<"div"> & { width?: number }) {
	return (
		<div
			data-slot="resizable-panel"
			className={cn("min-h-0 min-w-0 overflow-hidden", className)}
			style={{ ...style, ...(width != null ? { width, flex: "none" } : { flex: 1 }) }}
			{...props}
		>
			{children}
		</div>
	);
}

/** Shared 1px faded-edge hover indicator for single-sided outer container rails. */
export const RESIZE_EDGE_INDICATOR_CLASS =
	"hover:before:bg-muted-foreground/45 active:before:bg-muted-foreground/70 data-[active=true]:before:bg-muted-foreground/70 before:inset-y-4 before:w-px before:translate-x-0 before:delay-0 before:[mask-image:linear-gradient(to_bottom,transparent,rgb(0_0_0/0.1)_2rem,rgb(0_0_0/0.35)_4rem,rgb(0_0_0/0.7)_6.25rem,rgb(0_0_0/0.9)_7.75rem,black_9rem,black_calc(100%_-_9rem),rgb(0_0_0/0.9)_calc(100%_-_7.75rem),rgb(0_0_0/0.7)_calc(100%_-_6.25rem),rgb(0_0_0/0.35)_calc(100%_-_4rem),rgb(0_0_0/0.1)_calc(100%_-_2rem),transparent)] hover:before:delay-[120ms] focus-visible:before:delay-0 active:before:delay-0 data-[active=true]:before:delay-0";

export function ResizePill({
	orientation = "vertical",
}: {
	orientation?: "vertical" | "horizontal";
}) {
	const vertical = orientation === "vertical";
	return (
		<span
			aria-hidden="true"
			data-slot="resize-pill"
			className={cn(
				"bg-popover pointer-events-none absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 scale-90 items-center justify-center rounded-full opacity-0 shadow-sm ring-1 ring-(--pane-hairline) transition-[opacity,transform] delay-0 duration-100 ease-out motion-reduce:transition-none",
				"group-hover:scale-100 group-hover:opacity-85 group-hover:delay-[120ms] group-hover:duration-150",
				"group-focus-visible:scale-100 group-focus-visible:opacity-100 group-focus-visible:delay-0",
				"group-active:scale-100 group-active:opacity-100 group-active:delay-0 group-active:duration-75 group-data-[active=true]:scale-100 group-data-[active=true]:opacity-100 group-data-[active=true]:delay-0 group-data-[active=true]:duration-75",
				vertical ? "h-9 w-3" : "h-3 w-9",
			)}
		>
			<span
				className={cn(
					"bg-primary-brand/65 group-active:bg-primary-brand group-data-[active=true]:bg-primary-brand rounded-full transition-colors duration-150 motion-reduce:transition-none",
					vertical ? "h-3.5 w-0.5" : "h-0.5 w-3.5",
				)}
			/>
		</span>
	);
}

export function ResizableHandle({
	onResize,
	className,
	ariaLabel = "Resize pane",
	orientation = "vertical",
	qaId = "chat-pane-resize",
	children,
}: {
	onResize?: (delta: number) => void;
	className?: string;
	ariaLabel?: string;
	orientation?: "vertical" | "horizontal";
	qaId?: string;
	children?: ReactNode;
}) {
	const [active, setActive] = useState(false);
	const vertical = orientation === "vertical";
	const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!onResize) return;
		event.preventDefault();
		const handle = event.currentTarget;
		const start = vertical ? event.clientX : event.clientY;
		handle.setPointerCapture(event.pointerId);
		setActive(true);
		const onMove = (moveEvent: PointerEvent) => {
			onResize((vertical ? moveEvent.clientX : moveEvent.clientY) - start);
		};
		const onUp = (upEvent: PointerEvent) => {
			handle.releasePointerCapture(upEvent.pointerId);
			handle.removeEventListener("pointermove", onMove);
			handle.removeEventListener("pointerup", onUp);
			handle.removeEventListener("pointercancel", onUp);
			setActive(false);
		};
		handle.addEventListener("pointermove", onMove);
		handle.addEventListener("pointerup", onUp);
		handle.addEventListener("pointercancel", onUp);
	};
	const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (!onResize) return;
		const shrink = vertical ? "ArrowLeft" : "ArrowUp";
		const grow = vertical ? "ArrowRight" : "ArrowDown";
		if (event.key !== shrink && event.key !== grow) return;
		event.preventDefault();
		const step = event.shiftKey ? 40 : 12;
		onResize(event.key === shrink ? -step : step);
	};

	return (
		<div
			role="separator"
			aria-label={ariaLabel}
			aria-orientation={orientation}
			tabIndex={onResize ? 0 : undefined}
			data-slot="resizable-handle"
			data-qa-id={qaId}
			data-active={active ? "true" : undefined}
			className={cn(
				"group absolute z-10 touch-none bg-transparent outline-none",
				vertical
					? "inset-y-0 -right-1.5 w-2 cursor-col-resize"
					: "inset-x-0 -bottom-1 h-2 cursor-row-resize",
				!children &&
					(vertical
						? "before:absolute before:inset-y-0 before:left-1/2 before:w-0.5 before:-translate-x-1/2 before:bg-transparent before:content-['']"
						: "before:absolute before:inset-x-0 before:bottom-0.5 before:h-0.5 before:bg-transparent before:content-['']"),
				!children &&
					"focus-visible:before:bg-muted-foreground/60 before:transition-colors before:duration-150 motion-reduce:before:transition-none",
				!children &&
					(active ? "before:bg-muted-foreground/60" : "hover:before:bg-muted-foreground/35"),
				className,
			)}
			onPointerDown={handlePointerDown}
			onKeyDown={handleKeyDown}
		>
			{children}
		</div>
	);
}
