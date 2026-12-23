import { ShieldCheckIcon } from "lucide-react";
import { useId } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { HomeState, Source, SourceState } from "../contracts";
import { ConfirmAction } from "./ConfirmAction";

export const sourceNames = { slack: "Slack", jira: "Jira" };
export const sourceTint = { slack: "bg-[#cf559c]/12", jira: "bg-[#388bff]/12" };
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

export function SourceMark({
	source,
	className,
}: {
	readonly source: Source;
	readonly className?: string;
}) {
	return (
		<svg aria-hidden viewBox="0 0 16 16" className={cn("size-4 shrink-0", className)}>
			{source === "slack" ? (
				["#36c5f0", "#2eb67d", "#ecb22e", "#e01e5a"].map((fill, index) => (
					<g key={fill} fill={fill} transform={`rotate(${index * 90} 8 8)`}>
						<rect x="0.5" y="4.5" width="7" height="3" rx="1.5" />
						<path d="M7.5 3.5H6A1.5 1.5 0 1 1 7.5 2Z" />
					</g>
				))
			) : (
				<>
					<path fill="#579dff" d="M5 1h9a1 1 0 0 1 1 1v9a4 4 0 0 1-4-4V5H9a4 4 0 0 1-4-4Z" />
					<path fill="#388bff" d="M2.5 6H10v7.5a4 4 0 0 1-4-4A3.5 3.5 0 0 1 2.5 6Z" />
					<path fill="#1868db" d="M0 10.5h5V16a5 5 0 0 1-5-5.5Z" />
				</>
			)}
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
			data-qa-id={`home-status-${source}`}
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
					{status === "disconnected"
						? source === "slack"
							? "Mentions, requests and conversations"
							: "Assigned issues and recent comments"
						: statusText[status]}
				</p>
				{message && <p>{message}</p>}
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
	readonly state: HomeState;
	readonly connect: (source: Source) => void;
	readonly disconnect: (source: Source) => void;
}) {
	const consent = useId();
	const needsApproval = state.sources.some(
		(item) => item.status === "disconnected" || item.status === "reconnect",
	);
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
								aria-describedby={consent}
								disabled={!state.signedIn}
								data-qa-id={`home-connect-${item.source}`}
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
								This stops any current check and removes tasks that use this source. Nothing changes
								in Slack or Jira.
							</ConfirmAction>
						)}
					</li>
				))}
			</ul>
			<div className="text-muted-foreground flex items-start gap-2.5 px-1 text-xs leading-relaxed">
				<ShieldCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
				<p id={consent} data-qa-id="home-consent">
					<span className="text-foreground mb-1 block font-medium">
						{needsApproval ? "Connecting starts a read-only check." : "Checks are read-only."}
					</span>
					Kilo sends relevant Slack messages and Jira issues and comments from connected sources to{" "}
					<strong className="text-foreground font-medium">{state.model}</strong>. Slack may include
					private channels, one-to-one and group DMs when permitted. Checks run only while Kilo is
					running.
				</p>
			</div>
		</section>
	);
}
