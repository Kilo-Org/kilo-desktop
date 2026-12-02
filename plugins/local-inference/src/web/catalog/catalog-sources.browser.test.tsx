import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { ModelCatalogEntry, ModelDownload } from "../../contracts/index";
import {
	ANACONDA_CATALOG,
	bootLocalInferenceHost,
	usageSnapshot,
} from "../../test/local-inference-host";
import { LocalModelServerSettings } from "../settings/LocalModelServerSettings";

afterEach(cleanup);

const NVIDIA = {
	source: "kilo.nvidia/nvidia-models",
	title: "NVIDIA",
	access: { status: "signed-in", accountKey: "recipes" },
} as const;

const model = (id: string, name: string): ModelCatalogEntry => ({
	id,
	name,
	description: `${name} description.`,
	numParameters: 1_000_000_000,
	modelType: "Text Generation",
	publisher: "google",
	libraryName: "llama.cpp",
	license: "apache-2.0",
	contextWindowSize: 8_192,
	tags: [],
	quantizations: [
		{
			id: `${id}-q4`,
			method: "Q4_K_M",
			sizeBytes: 4 * 1024 ** 3,
			sha256: "4".repeat(64),
			fileName: "model.gguf",
			files: [{ role: "draft", name: "draft.gguf", sizeBytes: 1024 ** 3, sha256: "d".repeat(64) }],
		},
	],
	capabilities: { chat: true, embedding: false, vision: false, toolCalling: false },
});

describe("several model catalogs", () => {
	it("shows one tab per catalog and reads and downloads from the chosen one", async () => {
		const listCatalog = vi.fn(async (input?: { source?: string }) =>
			input?.source === NVIDIA.source
				? { models: [model("nemotron", "Nemotron")], total: 1 }
				: { models: [model("llama", "Llama")], total: 1 },
		);
		const startDownload = vi.fn(
			async (identity: { source?: string; modelId: string; quantizationId: string }) =>
				({
					...identity,
					status: "downloading",
					transferredBytes: 0,
					totalBytes: 5 * 1024 ** 3,
					percentage: 0,
				}) satisfies ModelDownload,
		);
		const host = await bootLocalInferenceHost({
			handlers: {
				listCatalog,
				startDownload,
				resolveCatalogAccess: async () => undefined,
				listDownloads: async () => [],
				listModels: async () => [],
				status: async () => ({ status: "idle" }),
				settings: async () => ({}),
				usage: async () => usageSnapshot,
				hardwareProfile: async () => ({
					name: "NVIDIA GeForce RTX 5090",
					kind: "dedicated-gpu",
					accelerator: "cuda",
					memoryTotalBytes: 32 * 1024 ** 3,
					systemMemoryTotalBytes: 64 * 1024 ** 3,
					memoryBandwidthGBps: 1792,
				}),
			},
			initialState: { catalogs: [ANACONDA_CATALOG, NVIDIA] },
		});
		const view = host.render(<LocalModelServerSettings />);
		const screen = page.elementLocator(view.baseElement);

		await screen.getByRole("button", { name: "Add model" }).click();
		await page.getByRole("menuitem", { name: "From catalog" }).click();
		const dialog = page.getByRole("dialog", { name: "Local Model Catalog" });
		await expect.element(dialog.getByRole("row", { name: /Llama/ })).toBeVisible();

		await dialog.getByRole("tab", { name: "NVIDIA" }).click();
		await expect
			.element(dialog.getByRole("tab", { name: "NVIDIA" }))
			.toHaveAttribute("aria-selected", "true");
		await dialog.getByRole("row", { name: /Nemotron/ }).click();
		await expect.element(dialog.getByText("5 GB", { exact: false }).first()).toBeVisible();
		await dialog.getByRole("button", { name: "Add model" }).click();

		await vi.waitFor(() =>
			expect(startDownload).toHaveBeenCalledWith({
				source: NVIDIA.source,
				modelId: "nemotron",
				quantizationId: "nemotron-q4",
			}),
		);
		expect(listCatalog).toHaveBeenCalledWith({ source: NVIDIA.source });
		await expect.element(dialog.getByText("Downloading 0%", { exact: true })).toBeVisible();
	});
});
