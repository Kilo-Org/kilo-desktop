import { describe, expect, it } from "vitest";

import { describeMcpReconnectResult } from "./mcp-refresh";

describe("describeMcpReconnectResult", () => {
	it("formats each MCP status concisely", () => {
		expect(describeMcpReconnectResult("Pages", { status: "connected" })).toEqual({
			tone: "success",
			title: "Refreshed tools for Pages",
		});
		expect(describeMcpReconnectResult("Pages", { status: "needs_auth" })).toEqual({
			tone: "warning",
			title: "Pages needs sign-in",
		});
		expect(describeMcpReconnectResult("Pages", { status: "disabled" })).toEqual({
			tone: "info",
			title: "Pages is disabled",
		});
		expect(
			describeMcpReconnectResult("Pages", { status: "failed", error: "503 Service Unavailable" }),
		).toEqual({
			tone: "error",
			title: "Couldn't refresh tools for Pages",
			description: "503 Service Unavailable",
		});
	});
});
