import { toast } from "@kilo-desktop/ui/components/sonner";

import type { MarketplaceMcpStatus } from "../contracts/index";

export interface McpToastSummary {
	readonly tone: "info" | "success" | "warning" | "error";
	readonly title: string;
	readonly description?: string;
}

export function describeMcpReconnectResult(
	name: string,
	status: MarketplaceMcpStatus,
): McpToastSummary {
	switch (status.status) {
		case "connected":
			return { tone: "success", title: `Refreshed tools for ${name}` };
		case "needs_auth":
			return { tone: "warning", title: `${name} needs sign-in` };
		case "disabled":
			return { tone: "info", title: `${name} is disabled` };
		case "failed":
		case "needs_client_registration":
			return {
				tone: "error",
				title: `Couldn't refresh tools for ${name}`,
				...(status.error ? { description: status.error } : {}),
			};
	}
}

export function showMcpToast(summary: McpToastSummary): void {
	const options = summary.description ? { description: summary.description } : undefined;
	switch (summary.tone) {
		case "success":
			toast.success(summary.title, options);
			break;
		case "info":
			toast.info(summary.title, options);
			break;
		case "warning":
			toast.warning(summary.title, options);
			break;
		case "error":
			toast.error(summary.title, options);
			break;
	}
}
