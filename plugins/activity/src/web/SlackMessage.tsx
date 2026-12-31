import type { DiscoveryMessage } from "@kilo-desktop/plugin-core/contracts";
import { slackTokens, type SlackToken } from "./slack-text";

const tokenStyle: Record<SlackToken["kind"], string | undefined> = {
	text: undefined,
	bold: "text-foreground font-semibold",
	code: "bg-muted rounded px-1 font-mono text-[0.9em]",
	mention: "text-info",
	link: "text-info",
};

export function SlackMessage({ message }: { readonly message: DiscoveryMessage }) {
	return (
		<blockquote className="wrap-anywhere whitespace-pre-line">
			{slackTokens(message.text).map(({ offset, kind, text: content }) => (
				<span key={offset} className={tokenStyle[kind]}>
					{content}
				</span>
			))}
		</blockquote>
	);
}
