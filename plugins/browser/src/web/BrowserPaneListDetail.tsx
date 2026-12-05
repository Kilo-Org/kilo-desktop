import type { PaneListDetailProps } from "@kilo-desktop/plugin-work-sessions/contracts";

function formatUrlHost(raw: string | undefined): string | null {
	if (!raw) return null;
	try {
		const url = new URL(raw);
		return url.host || null;
	} catch {
		return null;
	}
}

/** Host (and port) shown beside a browser tab in the unfolded session list. */
export function BrowserPaneListDetail({ pane }: PaneListDetailProps) {
	const host = formatUrlHost(pane.object?.id ?? pane.metadata.url);
	if (!host) return null;
	return <span className="truncate font-mono">{host}</span>;
}
