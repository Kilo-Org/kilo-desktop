import { useEffect, useState } from "react";
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CircleAlertIcon,
	ExternalLinkIcon,
	FileTextIcon,
	FolderIcon,
	LoaderCircleIcon,
	XIcon,
} from "lucide-react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import type {
	ToolCallStatus,
	ToolRendererImplementation,
	ToolRendererProps,
} from "@kilo-desktop/plugin-chat/contracts";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { parsePagesToolCall } from "./page-call";
import { pickPreferredUrl, rememberCallPages, useKnownPage } from "./page-title-cache";

function isCancelledStatus(status: ToolCallStatus): boolean {
	return status.type === "incomplete" && status.reason === "cancelled";
}

function isErrorStatus(status: ToolCallStatus, isError: boolean | undefined): boolean {
	if (isError) return true;
	return status.type === "incomplete" && status.reason !== "cancelled";
}

function firstLine(text: string): string {
	const line = text.split(/\r?\n/, 1)[0]?.trim() ?? text.trim();
	return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}

function StatusIcon({
	status,
	isError,
	targetKind,
}: {
	status: ToolCallStatus;
	isError: boolean | undefined;
	targetKind: "page" | "project" | "collection";
}) {
	if (status.type === "running" || status.type === "requires-action") {
		return <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />;
	}
	if (isCancelledStatus(status)) {
		return <XIcon className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />;
	}
	if (isErrorStatus(status, isError)) {
		return <CircleAlertIcon className="text-destructive size-3.5 shrink-0" aria-hidden="true" />;
	}
	if (targetKind === "project") {
		return <FolderIcon className="size-3.5 shrink-0" aria-hidden="true" />;
	}
	if (targetKind === "collection") {
		return <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />;
	}
	return <FileTextIcon className="size-3.5 shrink-0" aria-hidden="true" />;
}

/**
 * Compact transcript row for a Pages MCP tool call. Displays the action verb,
 * the resolved Page/Project title, and an external-link button that opens the
 * page in the user's system browser via `kernel/os` (never in the app's
 * embedded Browser pane). Failing calls surface an expandable error block.
 */
export function PagesToolCall({ Original, ...call }: ToolRendererProps) {
	const os = useDomainObject(KernelOs);
	const parsed = parsePagesToolCall(call);
	const known = useKnownPage(parsed?.server, parsed?.targetId);
	const [errorExpanded, setErrorExpanded] = useState(false);

	useEffect(() => {
		if (parsed && parsed.learned.length > 0) {
			rememberCallPages(call.toolCallId, parsed.server, parsed.learned);
		}
	}, [call.toolCallId, parsed]);

	if (!parsed) return <Original {...call} />;

	const inFlight = call.status.type === "running" || call.status.type === "requires-action";
	const cancelled = isCancelledStatus(call.status);
	const verb = inFlight ? parsed.liveVerb : parsed.doneVerb;
	const resolvedTitle = parsed.title ?? known?.title;
	const resolvedUrl = pickPreferredUrl(known?.url, parsed.url);
	const linkLabel =
		resolvedTitle ??
		(resolvedUrl ? (verb.toLowerCase().endsWith("project") ? "Open" : "Page") : undefined);

	const openInBrowser = () => {
		if (!resolvedUrl || !os) return;
		void os.methods.openExternal({ url: resolvedUrl }).catch(() => undefined);
	};

	const errorMessage = parsed.errorMessage;
	const ErrorChevron = errorExpanded ? ChevronDownIcon : ChevronRightIcon;

	return (
		<div className="flex min-w-0 flex-col py-1 text-sm" data-qa-id="pages-tool-call">
			<div className="text-muted-foreground flex min-w-0 items-center gap-2">
				<span className="bg-muted inline-flex size-6.5 shrink-0 items-center justify-center rounded-full">
					<StatusIcon status={call.status} isError={call.isError} targetKind={parsed.targetKind} />
				</span>
				<span
					className={cn(
						"flex min-w-0 items-center gap-1.5",
						cancelled && "line-through opacity-50",
					)}
				>
					<span className="shrink-0 font-medium">{verb}</span>
					{linkLabel ? (
						resolvedUrl && os ? (
							<button
								type="button"
								className="text-foreground/85 hover:text-foreground decoration-muted-foreground/40 hover:decoration-foreground/60 inline-flex min-w-0 items-center gap-1 truncate underline underline-offset-2 transition-colors"
								onClick={openInBrowser}
								title={resolvedUrl}
								data-qa-id="pages-tool-call-open-link"
							>
								<span className="truncate">{linkLabel}</span>
								<ExternalLinkIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
							</button>
						) : (
							<span className="truncate opacity-75">{linkLabel}</span>
						)
					) : null}
					{parsed.detail ? (
						<span className="shrink-0 text-xs opacity-60">{parsed.detail}</span>
					) : null}
					{errorMessage ? (
						<button
							type="button"
							className="text-destructive hover:text-destructive/80 inline-flex min-w-0 items-center gap-1 truncate text-xs transition-colors"
							onClick={() => setErrorExpanded((open) => !open)}
							aria-expanded={errorExpanded}
							data-qa-id="pages-tool-call-error-toggle"
						>
							<span className="truncate">{firstLine(errorMessage)}</span>
							<ErrorChevron className="size-3 shrink-0" aria-hidden="true" />
						</button>
					) : null}
				</span>
			</div>
			{errorMessage && errorExpanded ? (
				<pre
					className="border-destructive/30 bg-destructive/5 text-destructive mt-1 ml-8.5 overflow-x-auto rounded border px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap"
					data-qa-id="pages-tool-call-error-detail"
				>
					{errorMessage}
				</pre>
			) : null}
		</div>
	);
}

export const pagesToolRenderer: ToolRendererImplementation = {
	component: PagesToolCall,
	isInline: (call) => parsePagesToolCall(call) !== null,
};
