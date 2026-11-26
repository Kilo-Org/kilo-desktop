import type { ComponentProps, ReactNode } from "react";

/**
 * The catalog's model list: one bordered panel of collapsible rows, the same
 * shape as the Local Model Server's model list and the AI provider list.
 * Shared by the loaded list and its loading skeleton.
 */
export function ModelCatalogListFrame({
	children,
	...props
}: Omit<ComponentProps<"ul">, "className"> & { children: ReactNode }) {
	return (
		<ul
			className="border-border bg-card divide-border @container min-w-0 divide-y overflow-hidden rounded-lg border"
			{...props}
		>
			{children}
		</ul>
	);
}
