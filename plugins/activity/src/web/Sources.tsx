import type { ReactNode } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { ActivityState, Source, SourceState } from "../contracts";
import { ConfirmAction } from "./ConfirmAction";

export const sourceNames = { slack: "Slack", jira: "Jira", github: "GitHub" };
export const sourceTint = {
	slack: "bg-[#cf559c]/12",
	jira: "bg-[#388bff]/12",
	github: "bg-foreground/8",
};
const coverage = {
	slack: "Mentions, requests and conversations",
	jira: "Assigned issues and recent comments",
	github: "Review requests, your pull requests and assigned issues",
};
const statusText = {
	authorizing: "Waiting for approval",
	checking: "Checking",
	complete: "Check complete",
	failed: "Check failed",
	reconnect: "Reconnect required",
};
export const time = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
});

/** Slack's permalink encodes the message timestamp in microseconds. */
export function slackTimestamp(url: string) {
	const timestamp = url.match(/\/p(\d{13})\d{3}$/)?.[1];
	return timestamp ? Number(timestamp) : undefined;
}

const marks: Record<Source, ReactNode> = {
	slack: ["#36c5f0", "#2eb67d", "#ecb22e", "#e01e5a"].map((fill, index) => (
		<g key={fill} fill={fill} transform={`rotate(${index * 90} 8 8)`}>
			<rect x="0.5" y="4.5" width="7" height="3" rx="1.5" />
			<path d="M7.5 3.5H6A1.5 1.5 0 1 1 7.5 2Z" />
		</g>
	)),
	jira: (
		<>
			<path fill="#579dff" d="M5 1h9a1 1 0 0 1 1 1v9a4 4 0 0 1-4-4V5H9a4 4 0 0 1-4-4Z" />
			<path fill="#388bff" d="M2.5 6H10v7.5a4 4 0 0 1-4-4A3.5 3.5 0 0 1 2.5 6Z" />
			<path fill="#1868db" d="M0 10.5h5V16a5 5 0 0 1-5-5.5Z" />
		</>
	),
	github: (
		<path
			fill="currentColor"
			d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
		/>
	),
};

export function SourceMark({
	source,
	className,
}: {
	readonly source: Source;
	readonly className?: string;
}) {
	return (
		<svg
			aria-hidden
			data-source={source}
			viewBox="0 0 16 16"
			className={cn("size-4 shrink-0", className)}
		>
			{marks[source]}
		</svg>
	);
}

function dmAccess(scopes: string[]) {
	const direct = scopes.includes("search:read.im");
	const group = scopes.includes("search:read.mpim");
	if (direct && group) return "One-to-one and group DM search granted";
	if (direct) return "Group DM search not granted";
	return group ? "One-to-one DM search not granted" : "DM search not granted";
}

function SourceStatus({ item }: { readonly item: SourceState }) {
	const { source, status, label, lastSuccess, scopes, message } = item;
	const name = sourceNames[source];
	const problem = status === "failed" || status === "reconnect";
	return (
		<div
			data-qa-id={`activity-status-${source}`}
			aria-live="polite"
			aria-atomic
			className="flex min-w-36 flex-1 items-start gap-2.5"
		>
			<SourceMark source={source} className="mt-0.5 size-5" />
			<div className="text-muted-foreground flex min-w-0 flex-col gap-0.5 text-xs">
				<div className="flex flex-wrap items-baseline gap-x-2">
					<span className="text-foreground text-sm font-medium">{name}</span>
					{label && label !== name && <span>{label}</span>}
				</div>
				<p className={cn("flex items-center gap-1", problem && "text-destructive")}>
					{(status === "checking" || status === "authorizing") && <Spinner aria-hidden />}
					{status === "disconnected" ? coverage[source] : statusText[status]}
				</p>
				{message && <p>{message}</p>}
				{source === "github" && status === "disconnected" && (
					<p>Uses the account signed in to the GitHub CLI</p>
				)}
				{lastSuccess !== undefined && <p>Last checked {time.format(lastSuccess)}</p>}
				{source === "slack" &&
					(status === "checking" || status === "complete" || status === "failed") && (
						<p>{dmAccess(scopes)}</p>
					)}
			</div>
		</div>
	);
}

export function Sources({
	state,
	connect,
	disconnect,
}: {
	readonly state: ActivityState;
	readonly connect: (source: Source) => void;
	readonly disconnect: (source: Source) => void;
}) {
	return (
		<section aria-label="Sources" className="flex min-w-0 flex-col gap-4">
			{!state.signedIn && <p role="status">Sign in to Kilo to connect a source.</p>}
			<ul className="bg-card divide-y rounded-lg border px-3">
				{state.sources.map((item) => (
					<li key={item.source} className="flex flex-wrap items-center gap-3 py-3">
						<SourceStatus item={item} />
						{(item.status === "disconnected" || item.status === "reconnect") && (
							<Button
								variant="outline"
								size="sm"
								disabled={!state.signedIn}
								data-qa-id={`activity-connect-${item.source}`}
								onClick={() => connect(item.source)}
							>
								{item.status === "reconnect" ? "Reconnect" : "Connect"} {sourceNames[item.source]}
							</Button>
						)}
						{item.accountId && (
							<ConfirmAction
								key={item.accountId}
								id={`disconnect-${item.source}`}
								label={`Disconnect ${sourceNames[item.source]}`}
								onConfirm={() => disconnect(item.source)}
							>
								{`This stops any current check and removes tasks that use this source. ${
									item.source === "github"
										? "The GitHub CLI stays signed in."
										: `Nothing changes in ${sourceNames[item.source]}.`
								}`}
							</ConfirmAction>
						)}
					</li>
				))}
			</ul>
		</section>
	);
}
