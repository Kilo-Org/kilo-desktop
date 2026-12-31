import { describe, expect, it } from "vitest";

import type { AttachedCard } from "../../contracts";
import { prepareQueuedPrompt } from "../runtime/queued-prompt";
import { attachedCardOf, cardAttachment, decodeDraft, encodeDraft } from "./attached-card";

const card: AttachedCard = {
	kind: "acme.tools/ticket",
	title: "Fix [the] {export}; ☕, now",
	text: "Help me: 修正 the export\n> it's 100% broken; base64,",
	data: { labels: ["a;b,c", "é"] },
};

describe("attached cards", () => {
	it("read back from their attachment, and plain files are not cards", () => {
		const attachment = cardAttachment(card);
		expect(attachedCardOf(attachment)).toEqual(card);
		expect(
			attachedCardOf({
				name: "notes.txt",
				content: [{ type: "file", data: "data:text/plain;base64,aGk=", mimeType: "text/plain" }],
			}),
		).toBeNull();
		expect(
			attachedCardOf({
				name: "broken",
				content: [
					{ type: "file", data: "data:text/plain;card=%7B;base64,aGk=", mimeType: "text/plain" },
				],
			}),
		).toBeNull();
	});

	it("queue as a text file whose contents are the card's text", async () => {
		const { name, content } = cardAttachment(card);
		const { attachmentParts } = await prepareQueuedPrompt(
			{
				content: [],
				attachments: [{ id: "a", type: "file", name, content, status: { type: "complete" } }],
			},
			"ses_1",
			{},
		);
		const [part] = attachmentParts;
		expect(part).toMatchObject({ type: "file", mime: "text/plain", filename: card.title });
		if (part?.type !== "file") throw new Error("Not a file");
		await expect(fetch(part.url).then((response) => response.text())).resolves.toBe(card.text);
		expect(
			attachedCardOf({
				name,
				content: [{ type: "file", data: part.url, mimeType: part.mime }],
			}),
		).toEqual(card);
	});

	it("are kept in a draft with its text", () => {
		const draft = { text: "Start with the tests\n:card[x]{y}\n", cards: [card, card] };
		expect(decodeDraft(encodeDraft(draft))).toEqual(draft);
		expect(encodeDraft({ text: "Hi", cards: [] })).toBe("Hi");
		expect(decodeDraft(":card[x]{y}\nHi")).toEqual({ text: ":card[x]{y}\nHi", cards: [] });
	});
});
