import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";

import type { Card } from "../contracts";
import { GithubFacts } from "./GithubItem";
import { JiraFacts } from "./JiraIssue";

type Work = Exclude<Card["evidence"][number], { source: "slack" }>;

/** A check can keep an item without its details, so the link has to be enough to name it. */
function describe(work: Work) {
	const [owner, repository, , number] = work.url.split("/").slice(3);
	if (work.source === "jira") {
		const key = work.url.split("/").at(-1)!;
		return { reference: key, title: work.issue?.summary ?? key };
	}
	const reference = `${owner}/${repository}#${number}`;
	return { reference, title: work.item?.title ?? reference };
}

/** Everything one task covers, by title only so it can be scanned. Each opens its original. */
export function WorkList({ items }: { readonly items: readonly Work[] }) {
	const os = useDomainObject(KernelOs);
	return (
		<ul
			aria-label="Items in this task"
			className="bg-background border-border divide-y rounded-lg border px-3 @sm:px-4"
		>
			{items.map((work) => {
				const { reference, title } = describe(work);
				return (
					<li key={work.url} className="flex flex-col gap-1 py-2.5">
						<ExternalLink
							href={work.url}
							className="self-start font-medium text-pretty underline-offset-2 hover:underline"
							onOpen={(url) => void os?.methods.openExternal({ url }).catch(() => false)}
						>
							{title}
						</ExternalLink>
						<div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
							<span>{reference}</span>
							{work.source === "jira" && work.issue && <JiraFacts issue={work.issue} />}
							{work.source === "github" && work.item && <GithubFacts item={work.item} />}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
