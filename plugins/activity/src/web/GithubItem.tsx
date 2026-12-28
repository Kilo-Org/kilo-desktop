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

export function GithubFacts({ item }: { readonly item: DiscoveryGithubItem }) {
	const { kind, state, author, review } = item;
	const issueState: Label =
		state === "closed" ? [CircleCheckIcon, "Closed"] : [CircleDotIcon, "Open"];
	return (
		<>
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
		</>
	);
}

/** The pull request or issue as GitHub returned it, not as the agent described it. */
export function GithubItem({ item }: { readonly item: DiscoveryGithubItem }) {
	const { repository, number, title, description } = item;
	const reference = `${repository}#${number}`;
	return (
		<figure
			aria-label={reference}
			className="bg-background border-border flex flex-col gap-2.5 rounded-lg border p-3 @sm:p-4"
		>
			<figcaption className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
				<span className="text-foreground font-semibold">{reference}</span>
				<GithubFacts item={item} />
			</figcaption>
			<h3 className="font-semibold text-pretty">{title}</h3>
			{description && (
				<Description
					text={description}
					className="max-h-40 overflow-hidden [mask-image:linear-gradient(black_8rem,transparent_10rem)]"
				/>
			)}
		</figure>
	);
}
