/**
 * Reads whole messages out of Slack's search results and threads, so a suggestion
 * can show what was actually written instead of the agent's retelling of it.
 *
 * Slack's MCP server answers in text meant for a model, and a message can
 * contain lines that look like another message. Results and replies that aren't
 * numbered exactly 1 to N are therefore not quoted at all: showing nothing is
 * better than showing words under the wrong person's name. Channel history has
 * no numbers to check, so only its first message, which nothing can precede, is
 * quoted. The gateway asks for a page that starts at the message it needs.
 */
import { messageKey } from "./gateway-results";

interface Person {
	readonly id: string;
	readonly name: string;
}
export interface FoundMessage {
	/** `C123/p1792000000000100` */
	readonly key: string;
	readonly author: Person;
	readonly text: string;
}
export interface Place {
	readonly conversation: string;
	readonly direct: boolean;
}

const maxCharacters = 1500;
const permalink = /https:\/\/[a-z0-9-]+(?:\.enterprise)?\.slack\.com\/archives\/[A-Z0-9]+\/p\d{16}/;
const resultHeading = /^### Result (\d+) of (\d+)[ \t]*$/m;
const replyHeading = /^--- Reply (\d+) of (\d+) ---[ \t]*$/m;

function numbered(text: string, heading: RegExp): string[] {
	const parts = text.split(heading);
	const count = (parts.length - 1) / 3;
	const blocks: string[] = [];
	for (let index = 0; index < count; index++) {
		const [number, total, block] = parts.slice(index * 3 + 1, index * 3 + 4);
		if (Number(number) !== index + 1 || Number(total) !== count) return [];
		blocks.push(block!);
	}
	return blocks;
}

const results = (page: string) => numbered(page.replaceAll("\r\n", "\n"), resultHeading);

function field(head: string, name: string) {
	const line = head.split("\n").find((entry) => entry.startsWith(`${name}: `));
	return line?.slice(name.length + 2).trim();
}

/** `Ada Li <ada@example.com> (ID: U1)`, or `(U1)` in a thread. A name can hold brackets too. */
function sender(line = ""): Person | undefined {
	const [, name, id] =
		/^(.*?)(?:<[^<>]*>)?\s*\((?:ID: )?([UWB][A-Z0-9]+)\)(?:\s*\[BOT\])?$/.exec(
			line.slice(0, 500),
		) ?? [];
	return id && name?.trim() ? { id, name: name.trim() } : undefined;
}

/** `Ada Li <ada@example.com> (ID: U1), Bo (ID: U2)` */
function people(line = ""): Person[] {
	return [
		...line
			.slice(0, 2000)
			.matchAll(/(.*?)(?:<[^<>]*>)?\s*\(ID: ([A-Z0-9]+)\)(?:\s*\[BOT\])?,?\s*/g),
	].map(([, name, id]) => ({ id: id!, name: name!.trim() }));
}

function body(printed: string) {
	const text = printed.trim();
	// Slack escapes a typed ">", so a bare one on every line is the server's own quoting.
	const lines = text.split("\n");
	const quoted = lines.every((line) => line.startsWith(">"));
	const plain = (quoted ? lines.map((line) => line.replace(/^> ?/, "")).join("\n") : text).trim();
	return plain.length > maxCharacters ? `${plain.slice(0, maxCharacters)}…` : plain;
}

export function searchedMessages(page: string, self?: string) {
	const messages: FoundMessage[] = [];
	const known: Person[] = [];
	const places = new Map<string, Place>();
	for (const block of results(page)) {
		const [, head, printed] = /^([\s\S]*?)\nText:([\s\S]*)$/.exec(block) ?? [];
		if (head === undefined || printed === undefined) continue;
		const url = permalink.exec(field(head, "Permalink") ?? "")?.[0];
		const author = sender(field(head, "From"));
		const participants = people(field(head, "Participants"));
		known.push(...(author ? [author] : []), ...participants);
		if (!url) continue;
		const key = messageKey(url);
		const channel = (field(head, "Channel") ?? "").replace(/\s*\(ID: [A-Z0-9]+\)$/, "");
		const direct = !channel.startsWith("#");
		const others = participants.filter(({ id }) => id !== self).map(({ name }) => name);
		places.set(key.split("/")[0]!, {
			direct,
			conversation:
				(direct ? others.join(", ") : channel.slice(1)).slice(0, 200) || "Direct message",
		});
		const text = body(
			printed
				.split(/^Context (?:before|after):[ \t]*$/m)[0]!
				.trim()
				.replace(/(?:^|\n)---$/, ""),
		);
		if (author && text) messages.push({ key, author, text });
	}
	return { messages, people: known, places };
}

function threadMessage(block: string, channel: string): FoundMessage[] {
	const [, from, seconds, micros, printed] =
		/^\s*From: (.*)\nTime: .*\nMessage TS: (\d{10})\.(\d{6})[ \t]*(?:\n([\s\S]*))?$/.exec(block) ??
		[];
	const author = sender(from?.trim());
	const text = body(
		(printed ?? "").trimEnd().replace(/(?:(?:^|\n)(?:Reactions: |Thread: \d+ repl).*)+$/, ""),
	);
	return author && text ? [{ key: `${channel}/p${seconds}${micros}`, author, text }] : [];
}

export function threadMessages(page: string, channel: string): FoundMessage[] {
	const [, thread] =
		/^(?:\s*Channel: .*\n)?\s*=== THREAD PARENT MESSAGE ===[ \t]*\n([\s\S]*)$/.exec(
			page.replaceAll("\r\n", "\n"),
		) ?? [];
	if (thread === undefined) return [];
	// Slack's own spelling varies. It closes the page, so any reply above it was typed by the author.
	const alone = /\nNo thread mes+ages?\.?\s*$/.exec(thread);
	if (alone) return threadMessage(thread.slice(0, alone.index), channel);
	const [parent = ""] = thread.split(/^=== THREAD REPLIES\b.*$/m, 1);
	return [parent, ...numbered(thread, replyHeading)].flatMap((block) =>
		threadMessage(block, channel),
	);
}

/** The newest message on a page of channel history. Text below it could imitate the others. */
export function newestMessage(page: string, channel: string): FoundMessage[] {
	const [, first] =
		/^(?:\s*Channel: .*\n)?\s*=== Message from ([\s\S]*)$/.exec(page.replaceAll("\r\n", "\n")) ??
		[];
	const [block = ""] = (first ?? "").split(/^=== Message from /m, 1);
	const [, from, rest] =
		/^(.*?\([UWB][A-Z0-9]+\)(?: \[BOT\])?) at .*===[ \t]*\n([\s\S]*)$/.exec(block) ?? [];
	return from && rest ? threadMessage(`From: ${from}\nTime: \n${rest}`, channel) : [];
}

const label =
	/^(?:=== (?:THREAD (?:PARENT MESSAGE|REPLIES)|Message from)|--- Reply|### Result|Channel:|From:|Time:|Message[ _]TS:|Text:|Permalink:|Reactions:|Thread:|No thread)/i;

/** The layout of a page, without anything a person wrote. */
export function pageShape(page: string) {
	return page.split("\n", 12).map((line) => label.exec(line)?.[0] ?? (line.trim() ? "text" : ""));
}

/** `Channel: #team (C123)`, which opens a page of channel history. */
export function channelPlace(page: string): Place | undefined {
	const name = /^\s*Channel: #(\S+) \(/.exec(page)?.[1];
	return name ? { conversation: name.slice(0, 200), direct: false } : undefined;
}

export function profileFields(block: string, id: string) {
	if (field(block, "User ID") !== id) return undefined;
	const picture = field(block, "Profile Pic") ?? field(block, "Profile Picture");
	return {
		name: field(block, "Name"),
		photo: /https:\/\/[^\s()<>]+/.exec(picture ?? "")?.[0],
	};
}

/** The user search also matches other people, so only the block for this ID counts. */
export function searchedPerson(page: string, id: string) {
	for (const entry of results(page)) {
		const person = profileFields(entry, id);
		if (person) return person;
	}
	return undefined;
}

const mention = /<@([UW][A-Z0-9]+)>/g;

export function unnamedMentions(text: string) {
	return [...new Set([...text.matchAll(mention)].map(([, id]) => id!))];
}

export function nameMentions(text: string, name: (id: string) => string | undefined) {
	return text.replace(mention, (raw, id: string) => {
		const label = name(id)?.replace(/[<>|\n]/g, "");
		return label ? `<@${id}|${label}>` : raw;
	});
}
