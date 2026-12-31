import { describe, expect, it } from "vitest";

import { createMemoryStorage } from "@kilo-desktop/kernel/testing";

import { ChatDownloadStore, type PersistedChatDownloads } from "./ChatDownloadStore";

function createStore() {
	const storage = createMemoryStorage();
	const kv = storage.kv<PersistedChatDownloads>({
		namespace: "chat-downloads",
		defaults: { records: [] },
	});
	return { kv, store: new ChatDownloadStore(kv, () => 1_000) };
}

describe("ChatDownloadStore", () => {
	it("tracks download progress through completion or cancellation and persists terminal status", () => {
		const { kv, store } = createStore();

		store.attach(
			{
				chatId: "ses_1",
				source: "kilo.nvidia/nvidia-models",
				sourceTitle: "NVIDIA",
				sourceIcon: "nvidia",
				modelId: "qwen3-27b",
				quantizationId: "iq4_xs",
				label: "Qwen3.8-27B (IQ4_XS)",
				startedAt: 500,
			},
			[],
		);

		expect(store.list()).toEqual([
			expect.objectContaining({
				chatId: "ses_1",
				label: "Qwen3.8-27B (IQ4_XS)",
				sourceTitle: "NVIDIA",
				sourceIcon: "nvidia",
				startedAt: 500,
				status: "downloading",
				percentage: 0,
			}),
		]);

		store.syncDownloads(
			[
				{
					source: "kilo.nvidia/nvidia-models",
					modelId: "qwen3-27b",
					quantizationId: "iq4_xs",
					status: "downloading",
					transferredBytes: 700_000_000,
					totalBytes: 14_200_000_000,
					percentage: 5,
				},
			],
			"kilo.nvidia/nvidia-models",
		);
		expect(store.list()[0]).toMatchObject({
			status: "downloading",
			percentage: 5,
			transferredBytes: 700_000_000,
			totalBytes: 14_200_000_000,
		});

		store.syncDownloads(
			[
				{
					source: "kilo.nvidia/nvidia-models",
					modelId: "qwen3-27b",
					quantizationId: "iq4_xs",
					status: "completed",
					transferredBytes: 14_200_000_000,
					totalBytes: 14_200_000_000,
					percentage: 100,
					localModelId: "qwen3-installed",
				},
			],
			"kilo.nvidia/nvidia-models",
		);
		expect(store.list()[0]).toMatchObject({
			status: "completed",
			percentage: 100,
			localModelId: "qwen3-installed",
		});

		// Persisted in kv across restarts, and remains even when active downloads list empties.
		const reloaded = new ChatDownloadStore(kv, () => 2_000);
		reloaded.syncDownloads([], "kilo.nvidia/nvidia-models");
		expect(reloaded.list()[0]).toMatchObject({
			chatId: "ses_1",
			status: "completed",
			localModelId: "qwen3-installed",
		});
	});

	it("reconciles interrupted in-flight records on boot to cancelled or completed", () => {
		const { kv, store } = createStore();
		store.attach(
			{
				chatId: "ses_1",
				source: "anaconda",
				modelId: "m1",
				quantizationId: "q4",
				label: "Model 1",
				startedAt: 100,
			},
			[],
		);
		store.attach(
			{
				chatId: "ses_2",
				source: "anaconda",
				modelId: "m2",
				quantizationId: "q4",
				label: "Model 2",
				startedAt: 200,
			},
			[],
		);

		const rebooted = new ChatDownloadStore(kv, () => 3_000);
		rebooted.reconcileOnBoot(
			[
				{
					id: "m1-installed",
					name: "Model 1",
					path: "/models/m1.gguf",
					available: true,
					addedAt: 250,
					catalog: { source: "anaconda", modelId: "m1", quantizationId: "q4" },
				},
			],
			"anaconda",
		);

		expect(rebooted.list()).toEqual([
			expect.objectContaining({
				chatId: "ses_1",
				status: "completed",
				localModelId: "m1-installed",
			}),
			expect.objectContaining({ chatId: "ses_2", status: "cancelled" }),
		]);
	});
});
