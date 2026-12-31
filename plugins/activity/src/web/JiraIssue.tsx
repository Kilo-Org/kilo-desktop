import { CircleDotIcon, FlagIcon, UserRoundIcon } from "lucide-react";

import type { DiscoveryIssue } from "@kilo-desktop/plugin-core/contracts";

import { Description } from "./Description";

export function JiraIssue({ issue }: { readonly issue: DiscoveryIssue }) {
	return (
		<div className="flex flex-col gap-2">
			<div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs empty:hidden">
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
			</div>
			{issue.description && <Description text={issue.description} />}
		</div>
	);
}
