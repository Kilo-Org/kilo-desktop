import { describe, expect, it } from "vitest";
import type { ComposerContext } from "@kilo-desktop/plugin-chat/contracts";

import {
	parsePendingCatalogModelId,
	pendingCatalogModelId,
	PickerDownloadTracker,
} from "./PickerDownloadTracker";

function context(overrides: Partial<ComposerContext> = {}): ComposerContext {
	return {
		workSessionId: null,
		chatId: null,
		directory: null,
		workspaceId: null,
		workspaceFolders: [],
		...overrides,
	};
}

describe("PickerDownloadTracker", () => {
	it("round-trips pending catalog model ids even when source and modelId contain slashes or colons", () => {
		const id = pendingCatalogModelId({
			source: "kilo.anaconda/anaconda-models",
			modelId: "org/qwen3:8b",
			quantizationId: "q4_k_m",
		});
		expect(parsePendingCatalogModelId(id)).toEqual({
			source: "kilo.anaconda/anaconda-models",
			modelId: "org/qwen3:8b",
			quantizationId: "q4_k_m",
		});
		expect(parsePendingCatalogModelId("regular-local-model")).toBeNull();
	});

	it("scopes progress banners strictly to the origin chat and upgrades New Session origins when a chat is created", () => {
		const tracker = new PickerDownloadTracker();
		const identity = {
			source: "kilo.anaconda/anaconda-models",
			modelId: "qwen3-8b",
			quantizationId: "q4_k_m",
		};

		tracker.recordSelection(identity, "Qwen3 8B (Q4_K_M)", context());

		expect(tracker.matchesContext(identity, context())).toBe(true);
		expect(
			tracker.matchesContext(
				identity,
				context({ workSessionId: "wses_other", chatId: "ses_other" }),
			),
		).toBe(false);

		tracker.upgradeDraftOrigin({
			workSessionId: "wses_1",
			chatId: "ses_1",
			fromNewSession: true,
		});

		expect(tracker.matchesContext(identity, context())).toBe(false);
		expect(
			tracker.matchesContext(identity, context({ workSessionId: "wses_1", chatId: "ses_1" })),
		).toBe(true);
		expect(
			tracker.matchesContext(identity, context({ workSessionId: "wses_1", chatId: "ses_2" })),
		).toBe(false);
	});
});
