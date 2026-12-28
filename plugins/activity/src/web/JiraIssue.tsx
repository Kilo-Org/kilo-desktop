import { CircleDotIcon, FlagIcon, UserRoundIcon } from "lucide-react";

import type { DiscoveryIssue } from "@kilo-desktop/plugin-core/contracts";

import { Description } from "./Description";

export function JiraFacts({ issue }: { readonly issue: DiscoveryIssue }) {
	return (
		<>
			{issue.status && (
				<span className="inline-flex items-center gap-1.5">
					<CircleDotIcon aria-hidden className="size-3.5" />
					<span className="sr-only">Status: </span>
					{issue.status}
				</span>
			)}
			{issue.priority && (
				<span className="inline-flex items-center gap-1.5">
					<FlagIcon aria-hidden className="size-3.5" />
					<span className="sr-only">Priority: </span>
					{issue.priority}
				</span>
			)}
			{issue.assignee && (
				<span className="inline-flex items-center gap-1.5 @lg:ml-auto">
					<UserRoundIcon aria-hidden className="size-3.5" />
					<span className="sr-only">Assignee: </span>
					{issue.assignee}
				</span>
			)}
		</>
	);
}

/** The issue as Jira returned it, not as the agent described it. */
export function JiraIssue({
	url,
	issue,
}: {
	readonly url: string;
	readonly issue: DiscoveryIssue;
}) {
	const key = url.split("/").at(-1);
	return (
		<figure
			aria-label={key}
			className="bg-background border-border flex flex-col gap-2.5 rounded-lg border p-3 @sm:p-4"
		>
			<figcaption className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
				<span className="text-foreground font-semibold">{key}</span>
				<JiraFacts issue={issue} />
			</figcaption>
			<h3 className="font-semibold text-pretty">{issue.summary}</h3>
			{issue.description && <Description text={issue.description} />}
		</figure>
	);
}
