import { describe, expect, it } from "vitest";

import { isChatOnlyModel, type ActiveModelSource } from "./ChatModelSelectionContext";

const LOCAL = "kilo-desktop-model-server";

const source = {
	providerId: LOCAL,
	chatOnlyModelIds: ["qwen"],
	lockedChatOnlyModelIds: [],
} as unknown as ActiveModelSource;

describe("isChatOnlyModel", () => {
	it("is true for a chat-only model of the source's own provider", () => {
		expect(isChatOnlyModel(source, { providerID: LOCAL, modelID: "qwen" })).toBe(true);
	});

	it("is false for the same model id from another provider", () => {
		expect(isChatOnlyModel(source, { providerID: "kilo", modelID: "qwen" })).toBe(false);
	});

	it("is false for a model of the source that keeps its tools", () => {
		expect(isChatOnlyModel(source, { providerID: LOCAL, modelID: "llama" })).toBe(false);
	});

	it("is false without a source or a model", () => {
		expect(isChatOnlyModel(undefined, { providerID: LOCAL, modelID: "qwen" })).toBe(false);
		expect(isChatOnlyModel(source, undefined)).toBe(false);
	});
});
