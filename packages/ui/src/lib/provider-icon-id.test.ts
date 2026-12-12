import { describe, expect, it } from "vitest";

import { resolveProviderIconId } from "./provider-icon-id.js";

describe("resolveProviderIconId", () => {
	it("normalizes casing and whitespace", () => {
		expect(resolveProviderIconId("  Anthropic ")).toBe("anthropic");
	});

	it("maps kilocode / models.dev aliases to lobehub keys", () => {
		expect(resolveProviderIconId("kilo")).toBe("kilocode");
		expect(resolveProviderIconId("amazon-bedrock")).toBe("bedrock");
		expect(resolveProviderIconId("google-vertex")).toBe("vertexai");
		expect(resolveProviderIconId("cloudflare-workers-ai")).toBe("workersai");
		expect(resolveProviderIconId("github-copilot")).toBe("githubcopilot");
		expect(resolveProviderIconId("vercel-ai-gateway")).toBe("vercel");
		expect(resolveProviderIconId("kilo-desktop-model-server")).toBe("local");
		expect(resolveProviderIconId("thinkingmachines")).toBe("thinkingmachines");
		expect(resolveProviderIconId("tinker")).toBe("tinker");
		expect(resolveProviderIconId("tinker-serving")).toBe("tinker");
	});

	it("passes through unknown ids lowercased", () => {
		expect(resolveProviderIconId("Requesty")).toBe("requesty");
	});
});
