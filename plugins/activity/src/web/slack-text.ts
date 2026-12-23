export interface SlackToken {
	readonly offset: number;
	readonly kind: "text" | "bold" | "code" | "mention" | "link";
	readonly text: string;
}

const markup =
	/<([^<>\n]+)>|```([\s\S]+?)```|`([^`\n]+)`|(?<![\w*])\*(?=\S)([^*\n]*[^*\s])\*(?![\w*])/g;
const entities: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };
const decode = (text: string) => text.replace(/&(?:lt|gt|amp);/g, (entity) => entities[entity]!);

function reference(content: string): Omit<SlackToken, "offset"> {
	const [target = "", label] = content.split("|", 2);
	const prefixed = (sign: string, name: string) => (name.startsWith(sign) ? name : sign + name);
	switch (target[0]) {
		case "@":
			return { kind: "mention", text: prefixed("@", decode(label ?? "someone")) };
		case "#":
			return { kind: "mention", text: prefixed("#", decode(label ?? "channel")) };
		case "!":
			return {
				kind: "mention",
				text: prefixed("@", decode(label ?? (target.includes("^") ? "group" : target.slice(1)))),
			};
		default:
			return { kind: "link", text: decode(label ?? target) };
	}
}

/** Slack's message markup, limited to what a short quote needs. Anything else stays as typed. */
export function slackTokens(source: string, base = 0): SlackToken[] {
	const tokens: SlackToken[] = [];
	let end = 0;
	const plain = (text: string) => {
		if (text) tokens.push({ offset: base + end, kind: "text", text: decode(text) });
	};
	for (const match of source.matchAll(markup)) {
		const [raw, angled, block, code, bold] = match;
		const offset = base + match.index;
		plain(source.slice(end, match.index));
		end = match.index + raw.length;
		if (angled) tokens.push({ offset, ...reference(angled) });
		else if (bold)
			tokens.push(
				...slackTokens(bold, offset + 1).map((token) =>
					token.kind === "text" ? { ...token, kind: "bold" as const } : token,
				),
			);
		else tokens.push({ offset, kind: "code", text: decode((block ?? code)!.trim()) });
	}
	plain(source.slice(end));
	return tokens;
}

export const slackPlainText = (source: string) =>
	slackTokens(source)
		.map(({ text }) => text)
		.join("");
