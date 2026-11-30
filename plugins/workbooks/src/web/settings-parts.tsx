import type { ReactNode } from "react";

/** One part of Settings → Workbooks: a heading, an optional action beside it, then its content. */
export function SettingsGroup({
	title,
	action,
	qaId,
	children,
}: {
	readonly title: string;
	readonly action?: ReactNode;
	readonly qaId: string;
	readonly children: ReactNode;
}) {
	const headingId = `${qaId}-heading`;
	return (
		<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3" data-qa-id={qaId}>
			<div className="flex min-h-7 items-center justify-between gap-2">
				<h2 id={headingId} className="text-sm font-medium">
					{title}
				</h2>
				{action}
			</div>
			{children}
		</section>
	);
}

/** Cards in one bordered list, as other Settings pages show them. */
export function CardList({
	qaId,
	children,
}: {
	readonly qaId?: string;
	readonly children: ReactNode;
}) {
	return (
		<div className="bg-card min-w-0 overflow-hidden rounded-lg border">
			<div className="divide-border divide-y" data-qa-id={qaId}>
				{children}
			</div>
		</div>
	);
}

/** A labelled block inside an expanded card. */
export function DetailBlock({
	title,
	children,
}: {
	readonly title: string;
	readonly children: ReactNode;
}) {
	return (
		<section className="flex min-w-0 flex-col gap-2">
			<h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{title}</h3>
			{children}
		</section>
	);
}

/** A date as the cards show it, e.g. "29 Nov 2026". */
export function shortDate(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime())
		? iso
		: date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
