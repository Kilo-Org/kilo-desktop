import { describe, expect, it, vi } from "vitest";

import { Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import {
	HTML_RENDER_DOCUMENT_PATH,
	MCP_APP_HOST,
	MCP_APP_SHELL_HTML_MESSAGE,
	MCP_APP_WIDGET_DOCUMENT_PATH,
} from "../../contracts";
import { bootChatMain } from "../test-boot";

async function boot(options: { embedded?: boolean } = {}) {
	const register = vi.fn((_registration: Record<string, unknown>) => () => undefined);
	const booted = await bootChatMain(
		options.embedded === false ? {} : { chatHostServices: { embeddedHosts: { register } } },
	);
	return { ...booted, register };
}

const context = (chatId: string | null): ToolCallContext => ({
	chatId,
	workSessionId: chatId ? "wses_1" : null,
	workspaceId: null,
	callId: chatId ? "call_1" : null,
	external: chatId === null,
	signal: new AbortController().signal,
});

describe("the html_render tool", () => {
	async function tool() {
		const { kernel } = await boot();
		return kernel.kernelSdk.extensions
			.list(Tool)
			.find((candidate) => candidate.key === "kilo.chat/html_render")!;
	}

	it("is a read-only tool", async () => {
		const contribution = await tool();

		expect(contribution.metadata).toMatchObject({ title: "Show HTML page", readOnly: true });
	});

	it("acknowledges a page shown in a Kilo chat", async () => {
		const { implementation } = await tool();
		const input = implementation!.input.parse({ title: " Chart ", html: "<p>x</p>" });

		expect(await implementation!.run(input, context("ses_1"))).toMatchObject({
			rendered: true,
			title: "Chart",
		});
	});

	it("tells an external caller nobody would see the page", async () => {
		const { implementation } = await tool();
		const input = implementation!.input.parse({ title: "Chart", html: "<p>x</p>" });

		expect(await implementation!.run(input, context(null))).toEqual({
			error: expect.stringContaining("Kilo Desktop chat"),
		});
	});

	it("rejects pages outside the size limits", async () => {
		const { implementation } = await tool();

		expect(implementation!.input.safeParse({ title: "", html: "<p>x</p>" }).success).toBe(false);
		expect(
			implementation!.input.safeParse({ title: "T", html: "<p>x</p>", height: 10 }).success,
		).toBe(false);
	});
});

describe("the mcp-app embedded host", () => {
	it("serves the widget and page shells under their own security profiles", async () => {
		const { register } = await boot();

		expect(register).toHaveBeenCalledTimes(1);
		const registration = register.mock.calls[0]![0] as {
			host: string;
			documents: Record<string, string>;
			securityProfiles: Record<string, string>;
		};
		expect(registration.host).toBe(MCP_APP_HOST);
		expect(registration.securityProfiles).toEqual({
			[MCP_APP_WIDGET_DOCUMENT_PATH]: "active-untrusted-content",
			[HTML_RENDER_DOCUMENT_PATH]: "html-render-content",
		});
		expect(registration.documents[HTML_RENDER_DOCUMENT_PATH]).toContain(MCP_APP_SHELL_HTML_MESSAGE);
		expect(registration.documents[MCP_APP_WIDGET_DOCUMENT_PATH]).toContain(
			"event.source !== window.parent",
		);
	});

	it("registers nothing where the host has no embedded hosts", async () => {
		const { register } = await boot({ embedded: false });

		expect(register).not.toHaveBeenCalled();
	});
});
