import {
	CircleCheckIcon,
	CircleDotIcon,
	CircleXIcon,
	ClockIcon,
	EyeIcon,
	GitMergeIcon,
	GitPullRequestClosedIcon,
	GitPullRequestDraftIcon,
	GitPullRequestIcon,
	type LucideIcon,
	UserRoundIcon,
} from "lucide-react";

import type { DiscoveryGithubItem } from "@kilo-desktop/plugin-core/contracts";

import { Description } from "./Description";

type Label = readonly [LucideIcon, string];

const pullRequestStates: Record<DiscoveryGithubItem["state"], Label> = {
	open: [GitPullRequestIcon, "Open"],
	draft: [GitPullRequestDraftIcon, "Draft"],
	merged: [GitMergeIcon, "Merged"],
	closed: [GitPullRequestClosedIcon, "Closed"],
};
const reviews: Record<NonNullable<DiscoveryGithubItem["review"]>, Label> = {
	approved: [CircleCheckIcon, "Approved"],
	"changes-requested": [CircleXIcon, "Changes requested"],
	"review-required": [EyeIcon, "Review required"],
};
const checks: Record<NonNullable<DiscoveryGithubItem["checks"]>, Label> = {
	passing: [CircleCheckIcon, "Checks passed"],
	failing: [CircleXIcon, "Checks failed"],
	pending: [ClockIcon, "Checks running"],
};

function Fact({ label: [Icon, text] }: { readonly label: Label }) {
	return (
		<span className="inline-flex items-center gap-1.5">
			<Icon aria-hidden className="size-3.5" />
			{text}
		</span>
	);
}

export function GithubItem({ item }: { readonly item: DiscoveryGithubItem }) {
	const { kind, state, author, review } = item;
	const issueState: Label =
		state === "closed" ? [CircleCheckIcon, "Closed"] : [CircleDotIcon, "Open"];
	return (
		<div className="flex flex-col gap-2">
			<div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
				<Fact label={kind === "issue" ? issueState : pullRequestStates[state]} />
				{review && <Fact label={reviews[review]} />}
				{item.checks && <Fact label={checks[item.checks]} />}
				{author && (
					<span className="inline-flex items-center gap-1.5 @lg:ml-auto">
						<UserRoundIcon aria-hidden className="size-3.5" />
						<span className="sr-only">Author: </span>
						{author}
					</span>
				)}
			</div>
			{item.description && <Description text={item.description} />}
		</div>
	);
}
