import type { Attachment, CreateAttachment } from "@assistant-ui/react";

import { attachedCardSchema, type AttachedCard } from "../../contracts";

/*
 * An attached card travels as an ordinary text file attachment, so sending,
 * queueing, editing, reverting and forking carry it as they carry any file,
 * and Kilo gives its text to the model without showing it in the transcript.
 * What to draw rides in the file's data URL, as a `card` parameter that
 * everything reading the file's contents ignores:
 * `data:text/plain;card=<encoded JSON>;base64,<text>`.
 */

const CARD_MIME = "text/plain";
const CARD_URL_START = `data:${CARD_MIME};card=`;
const CARD_URL = /^data:text\/plain;card=([^;,]+);base64,([A-Za-z0-9+/=]*)$/u;

function toBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

function fromBase64(base64: string): string {
	return new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
}

function cardUrl({ kind, text, data }: AttachedCard): string {
	return `${CARD_URL_START}${encodeURIComponent(JSON.stringify({ kind, data }))};base64,${toBase64(text)}`;
}

function parseCard(title: string, url: string): AttachedCard | null {
	if (!url.startsWith(CARD_URL_START)) return null;
	const [, header, text] = CARD_URL.exec(url) ?? [];
	if (!header || !text) return null;
	try {
		const drawn: unknown = JSON.parse(decodeURIComponent(header));
		const card = attachedCardSchema.safeParse({
			...(drawn as object),
			title,
			text: fromBase64(text),
		});
		return card.success ? card.data : null;
	} catch {
		return null;
	}
}

export function cardAttachment(card: AttachedCard): CreateAttachment {
	return {
		type: "file",
		name: card.title,
		contentType: CARD_MIME,
		content: [{ type: "file", data: cardUrl(card), mimeType: CARD_MIME, filename: card.title }],
	};
}

/** The card an attachment is, or null for a plain file. */
export function attachedCardOf(
	attachment: Pick<Attachment, "name" | "content">,
): AttachedCard | null {
	const file = attachment.content?.find((part) => part.type === "file");
	return file?.type === "file" ? parseCard(attachment.name, file.data) : null;
}

/** A composer's unsent content, as far as drafts keep it: other files are not kept. */
export interface ComposerDraft {
	readonly text: string;
	readonly cards: readonly AttachedCard[];
}

const DRAFT_CARD = /^:card\[([^\]\n]+)\]\{([^}\n]+)\}\n/u;

/** A draft as `kilo.chat/drafts` keeps it: its cards, a line each, then its text. */
export function encodeDraft({ text, cards }: ComposerDraft): string {
	const lines = cards.map(
		(card) => `:card[${encodeURIComponent(JSON.stringify(card.title))}]{${cardUrl(card)}}\n`,
	);
	return `${lines.join("")}${text}`;
}

export function decodeDraft(draft: string): ComposerDraft {
	const cards: AttachedCard[] = [];
	let text = draft;
	for (let match = DRAFT_CARD.exec(text); match; match = DRAFT_CARD.exec(text)) {
		const card = parseDraftCard(match[1]!, match[2]!);
		if (!card) break;
		cards.push(card);
		text = text.slice(match[0].length);
	}
	return { text, cards };
}

function parseDraftCard(title: string, url: string): AttachedCard | null {
	try {
		return parseCard(JSON.parse(decodeURIComponent(title)) as string, url);
	} catch {
		return null;
	}
}
