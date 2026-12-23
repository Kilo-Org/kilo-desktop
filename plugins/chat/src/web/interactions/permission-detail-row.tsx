import type { ReactNode } from "react";

export function DetailRow({
	label,
	children,
}: {
	readonly label: string;
	readonly children: ReactNode;
}) {
	return (
		<div className="flex min-w-0 gap-2 text-sm">
			<span className="text-muted-foreground shrink-0">{label}</span>
			<span className="min-w-0 break-words">{children}</span>
		</div>
	);
}
