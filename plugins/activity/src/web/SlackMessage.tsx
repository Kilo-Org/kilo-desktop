import { HashIcon, MessageCircleIcon } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@kilo-desktop/ui/components/avatar";

import type { Card } from "../contracts";
import { slackTokens, type SlackToken } from "./slack-text";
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
		<figure className="bg-background border-border flex flex-col gap-2.5 rounded-lg border p-3 @sm:p-4">
			<figcaption className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<Avatar size="sm" className="rounded-md after:rounded-md">
					{avatar && <AvatarImage src={avatar} alt="" className="rounded-md" />}
					<AvatarFallback aria-hidden className="rounded-md text-xs">
						{initials(author)}
					</AvatarFallback>
				</Avatar>
				<span className="font-semibold">{author}</span>
				<span className="text-muted-foreground inline-flex min-w-0 items-center gap-0.5">
					<Conversation aria-hidden className="size-3.5 shrink-0" />
					<span>{conversation}</span>
				</span>
				<span className="text-muted-foreground text-xs tabular-nums @lg:ml-auto">
					{sentAt(url)}
				</span>
			</figcaption>
			<blockquote className="wrap-anywhere whitespace-pre-line">
				{slackTokens(text).map(({ offset, kind, text: content }) => (
					<span key={offset} className={tokenStyle[kind]}>
						{content}
					</span>
				))}
			</blockquote>
		</figure>
	);
}
