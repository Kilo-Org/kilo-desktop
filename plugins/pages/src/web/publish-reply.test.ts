import { expect, it, vi } from "vitest";

import { publishReply, suggestedTitle } from "./publish-reply";

const destination = { id: "docs", url: "https://draft.quill.pub/mcp" };
const url = "https://draft.quill.pub/p/123/Decision";
const reply = {
	messageId: "reply-1",
	markdown: "# Decision\n\n**Ship**\n\n```ts\nconst x = 1;\n```",
};

it.each([
	{ isError: true, structuredContent: { url } },
	{ structuredContent: { url, applied: false } },
	{ structuredContent: { url: "https://other.example.org/p/page" } },
	{ structuredContent: { url: "https://draft.quill.pub/connect" } },
	{ structuredContent: { url: "javascript:alert(1)" } },
	{ content: [] },
])("never presents a refused or invalid receipt as a published Page: %j", async (result) => {
	await expect(publishReply(async () => result, destination, reply, "Choice")).rejects.toThrow();
});

it("publishes body Markdown privately, replaying the same write after an uncertain result", async () => {
	const call = vi
		.fn()
		.mockRejectedValueOnce(new Error("timeout"))
		.mockResolvedValue({ structuredContent: { url } });
	const title = suggestedTitle(reply.markdown);
	expect(title).toBe("Decision");
	await expect(publishReply(call, destination, reply, title)).rejects.toThrow();
	await expect(publishReply(call, destination, reply, title)).resolves.toBe(url);
	expect(call.mock.calls[0]).toEqual([
		destination,
		"create_page",
		{
			title: "Decision",
			markdown: "**Ship**\n\n```ts\nconst x = 1;\n```",
			nonce: expect.any(String),
		},
	]);
	expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
	await publishReply(call, destination, reply, "New title");
	expect(call.mock.calls[2]?.[2].nonce).not.toBe(call.mock.calls[0]?.[2].nonce);
	expect(call.mock.calls[2]?.[2].markdown).toBe(reply.markdown);
	await publishReply(call, destination, reply, title);
	expect(call.mock.calls[3]?.[2].nonce).not.toBe(call.mock.calls[0]?.[2].nonce);
});
