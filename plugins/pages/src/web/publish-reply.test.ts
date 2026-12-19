import { expect, it, vi } from "vitest";

import { PublishReplyError, publishReply, suggestedTitle } from "./publish-reply";

const destination = { id: "docs", url: "https://draft.quill.pub/mcp" };
const url = "https://draft.quill.pub/p/123/Decision";
const reply = {
	messageId: "reply-1",
	markdown: "# Decision\n\n**Ship**\n\n```ts\nconst x = 1;\n```",
};

it.each([
	{ isError: true, structuredContent: { url } },
	{ structuredContent: { url, applied: false } },
	{ structuredContent: { url, superseded: true } },
	{ structuredContent: { url: "https://other.example.org/p/page" } },
	{ structuredContent: { url: "https://draft.quill.pub/connect" } },
	{ structuredContent: { url: "https://draft.quill.pub/p/%2e%2e/connect" } },
	{ structuredContent: { url: "https://draft.quill.pub/p/123/..%2f..%2fconnect" } },
	{ structuredContent: { url: "https://draft.quill.pub/p/123/..%5cconnect" } },
	{ structuredContent: { url: "https://draft.quill.pub/p/123/a%00b" } },
	{ structuredContent: { url: "https://draft.quill.pub/p/123?redirect=https://evil.example" } },
	{ structuredContent: { url: "https://draft.quill.pub/p/123#frag" } },
	{ structuredContent: { url: "javascript:alert(1)" } },
	{ content: [] },
])("never presents a refused or invalid receipt as a published Page: %j", async (result) => {
	await expect(publishReply(async () => result, destination, reply, "Choice")).rejects.toThrow();
});

it("rotates the nonce after definite refusals and classifies Pages error codes", async () => {
	const call = vi
		.fn()
		.mockResolvedValueOnce({ isError: true, structuredContent: { code: "nonce_conflict" } })
		.mockResolvedValueOnce({
			isError: true,
			structuredContent: { code: "oauth_insufficient_scope" },
		})
		.mockResolvedValueOnce({ structuredContent: { url } });
	await expect(publishReply(call, destination, reply, "Conflict")).rejects.toMatchObject({
		kind: "nonce_conflict",
	});
	await expect(publishReply(call, destination, reply, "Conflict")).rejects.toBeInstanceOf(
		PublishReplyError,
	);
	expect(call.mock.calls[1]?.[2].nonce).not.toBe(call.mock.calls[0]?.[2].nonce);
	await expect(publishReply(call, destination, reply, "Conflict")).resolves.toBe(url);
	expect(call.mock.calls[2]?.[2].nonce).not.toBe(call.mock.calls[1]?.[2].nonce);
});

it("sanitizes control characters and respects the 59-code-unit title cap without splitting emoji", () => {
	expect(suggestedTitle("> **Ship\u0007 plan**")).toBe("Ship plan");
	const withEmoji = `${"a".repeat(58)}🚀extra`;
	const title = suggestedTitle(withEmoji);
	expect(title.length).toBeLessThanOrEqual(59);
	expect(title).toBe("a".repeat(58));
});

it("strips matching formatted or EOF H1s, keeps indented code blocks, and ignores empty structuredContent", async () => {
	const call = vi.fn().mockResolvedValue({
		structuredContent: {},
		content: [{ type: "text", text: JSON.stringify({ url }) }],
	});

	await publishReply(
		call,
		destination,
		{ messageId: "h1-fmt", markdown: "# **Decision**\n\nBody" },
		suggestedTitle("# **Decision**\n\nBody"),
	);
	expect(call.mock.calls[0]?.[2].markdown).toBe("Body");

	await publishReply(
		call,
		destination,
		{ messageId: "h1-eof", markdown: "# Decision" },
		"Decision",
	);
	expect(call.mock.calls[1]?.[2].markdown).toBe("");

	const indentedCode = "    # Decision\n    const x = 1;";
	await publishReply(
		call,
		destination,
		{ messageId: "code-block", markdown: indentedCode },
		"Decision",
	);
	expect(call.mock.calls[2]?.[2].markdown).toBe(indentedCode);

	const longHeading = `# ${"Quarterly partnership rollout ".repeat(3).trim()}\n\nBody`;
	await publishReply(
		call,
		destination,
		{ messageId: "h1-long", markdown: longHeading },
		suggestedTitle(longHeading),
	);
	expect(call.mock.calls[3]?.[2].markdown).toBe("Body");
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
