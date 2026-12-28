import type { ComponentProps, ReactNode } from "react";

export type PaneTabStatus = "busy" | "attention" | "unread";

export const PANE_TAB_STATUS_LABEL: Record<PaneTabStatus, string> = {
	busy: "Working",
	attention: "Needs your attention",
	unread: "Unread",
};

export const PANE_TAB_STATUS_ICON_CLASS_NAME: Record<PaneTabStatus, string> = {
	busy: "text-info motion-safe:animate-pulse",
	attention: "text-warning",
	unread: "text-foreground",
};

export function PaneTabStatusIcon({
	status,
	children,
	...props
}: {
	status: PaneTabStatus | null | undefined;
	children: ReactNode;
} & Omit<ComponentProps<"span">, "children">) {
	if (!status) return children;
	return (
		<span
			role="status"
			aria-label={PANE_TAB_STATUS_LABEL[status]}
			data-status={status}
			className="relative flex shrink-0"
			{...props}
		>
			{children}
			{status === "unread" ? (
				<span
					aria-hidden
					className="bg-primary-brand ring-background absolute -top-0.5 -right-0.5 size-1.5 rounded-full ring-1"
				/>
			) : null}
		</span>
	);
}
