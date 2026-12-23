import { HashIcon, MessageCircleIcon } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@kilo-desktop/ui/components/avatar";

import type { Card } from "../contracts";
import { slackTokens, type SlackToken } from "./slack-text";
import { SourceLink } from "./SourceLink";
import { sentAt } from "./Sources";

const tokenStyle: Record<SlackToken["kind"], string | undefined> = {
	text: undefined,
	bold: "font-semibold",
	code: "bg-muted rounded px-1 font-mono text-[0.9em]",
	mention: "text-info",
	link: "text-info",
};

function initials(name: string) {
	return name
		.split(/\s+/)
		.slice(0, 2)
		.map((word) => [...word][0]?.toUpperCase())
		.join("");
}

export function SlackMessage({ message }: { readonly message: NonNullable<Card["message"]> }) {
	const { url, conversation, direct, author, avatar, text } = message;
	const Conversation = direct ? MessageCircleIcon : HashIcon;
	return (
		<figure className="flex flex-col gap-3">
			<div className="flex items-center gap-1.5">
				<Conversation aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
				<span className="min-w-0 flex-1 truncate font-medium">{conversation}</span>
				<SourceLink url={url} />
			</div>
			<div className="flex items-start gap-2.5">
				<Avatar className="rounded-md after:rounded-md">
					{avatar && <AvatarImage src={avatar} alt="" className="rounded-md" />}
					<AvatarFallback aria-hidden className="rounded-md text-xs">
						{initials(author)}
					</AvatarFallback>
				</Avatar>
				<div className="min-w-0 flex-1">
					<figcaption className="flex flex-wrap items-baseline gap-x-2">
						<span className="font-semibold">{author}</span>
						<span className="text-muted-foreground text-xs tabular-nums">{sentAt(url)}</span>
					</figcaption>
					<blockquote className="text-foreground/85 wrap-anywhere whitespace-pre-line">
						{slackTokens(text).map(({ offset, kind, text: content }) => (
							<span key={offset} className={tokenStyle[kind]}>
								{content}
							</span>
						))}
					</blockquote>
				</div>
			</div>
		</figure>
	);
}
