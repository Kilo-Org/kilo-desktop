import { useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { PluginEntry } from "@kilo-desktop/kernel";
import { modelKey, type ModelInfo, type ModelsState } from "@kilo-desktop/plugin-core/contracts";

import {
	Composer,
	ComposerBanner,
	ModelSource,
	type ModelSourceImplementation,
	type ModelSourceState,
} from "../contracts";
import { TEST_MODELS } from "../test/fake-core";
import { renderChat as renderAgentPane } from "../test/render-chat";

afterEach(() => {
	vi.unstubAllGlobals();
});

const LOCAL = "kilo-desktop-model-server";

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function localSource(
	implementation: ModelSourceImplementation,
	{ settingsSection = "local-model-server" }: { settingsSection?: string | null } = {},
) {
	const web: PluginEntry = {
		register(sdk) {
			sdk.extensions.implement(ModelSource, "local", implementation);
		},
	};
	return {
		manifest: {
			manifestVersion: 1,
			id: "acme.local",
			displayName: "Acme local",
			version: "1.0.0",
			requires: { "kilo.chat/model-source": "optional" },
			contributes: {
				extensions: {
					"kilo.chat/model-source": [
						{
							id: "local",
							aiProviderId: LOCAL,
							title: "Local Model Server",
							...(settingsSection ? { settingsSection } : {}),
						},
					],
				},
			},
		},
		web,
	};
}

const state = (patch: Partial<ModelSourceState> = {}): ModelSourceState => ({
	status: { status: "idle" },
	modelIds: [],
	pending: false,
	...patch,
});

const qwen: ModelInfo = {
	aiProviderId: LOCAL,
	modelId: "qwen",
	name: "Qwen",
	variants: [],
	attachments: true,
	reasoning: false,
	free: false,
	byok: false,
};

/** kilo.core's models with the local provider serving Qwen, its default. */
const modelsWithLocalModel: ModelsState = {
	...TEST_MODELS,
	aiProviders: {
		[LOCAL]: {
			id: LOCAL,
			name: "Local",
			connected: true,
			source: "config",
			env: [],
			canDisconnect: false,
		},
	},
	models: { [modelKey(qwen)]: qwen },
	defaults: { [LOCAL]: "qwen" },
};

async function send(text: string) {
	await userEvent.fill(page.getByTestId("kilo-composer-input"), text);
	await page.getByTestId("kilo-composer-send").click();
}

describe("the model-source point", () => {
	it("loads the prompt's model before sending it", async () => {
		const loading = deferred();
		const prepare = vi.fn(() => loading.promise);
		const host = await renderAgentPane({
			models: modelsWithLocalModel,
			plugins: [
				localSource({ State: ({ children }) => children(state({ modelIds: ["qwen"] })), prepare }),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		await send("Hello local");

		await vi.waitFor(
			() =>
				expect(prepare).toHaveBeenCalledWith(
					"qwen",
					expect.objectContaining({ signal: expect.any(AbortSignal) }),
				),
			{ timeout: 10_000 },
		);
		expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(0);
		loading.resolve();
		await vi.waitFor(
			() =>
				expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(1),
			{ timeout: 10_000 },
		);
	});

	it("sends prompts for other providers without loading anything", async () => {
		const prepare = vi.fn(async () => undefined);
		const host = await renderAgentPane({
			plugins: [localSource({ State: ({ children }) => children(state()), prepare })],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByRole("option", { name: /Deep Two/ }).click();
		await send("Hello acme");

		await vi.waitFor(
			() =>
				expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(1),
			{ timeout: 10_000 },
		);
		const [prompt] = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
		expect((prompt!.body as { model: unknown }).model).toEqual({
			providerID: "acme",
			modelID: "deep-2",
		});
		expect(prepare).not.toHaveBeenCalled();
	});

	it("adds the source's rail to the picker and starts it when chosen", async () => {
		const start = vi.fn(async () => undefined);
		await renderAgentPane({
			plugins: [localSource({ State: ({ children }) => children(state()), start })],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		const rail = page.getByTestId(`kilo-model-selector-rail-${LOCAL}`);
		await expect.element(rail, { timeout: 10_000 }).toBeEnabled();
		await rail.click();

		await vi.waitFor(() => expect(start).toHaveBeenCalledOnce(), { timeout: 10_000 });
		await expect
			.element(page.getByRole("button", { name: "Add a local model" }), { timeout: 10_000 })
			.toBeVisible();
	});

	it("marks a chat-only model on its chip, explains why on hover, and opens its coding tools", async () => {
		const openModelSettings = vi.fn(async () => undefined);
		await renderAgentPane({
			models: modelsWithLocalModel,
			plugins: [
				localSource({
					State: ({ children }) =>
						children(state({ modelIds: ["qwen"], chatOnlyModelIds: ["qwen"] })),
					openModelSettings,
				}),
			],
		});

		const chip = page.getByTestId("kilo-model-selector-trigger");
		await chip.click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		const badge = page.getByTestId("composer-chat-only-badge");
		await expect.element(badge, { timeout: 10_000 }).toHaveTextContent("Chat only");
		// Its own control, so it can take focus and taps of its own.
		await expect.element(chip.getByTestId("composer-chat-only-badge")).not.toBeInTheDocument();
		await expect
			.element(chip)
			.toHaveAttribute("aria-label", "Select model, chat only: can’t edit files or run commands");
		await expect.element(page.getByTestId("composer-chat-only-hint")).not.toBeInTheDocument();
		// A long model name truncates in the chip; its tooltip still names it in full.
		await userEvent.hover(chip);
		await vi.waitFor(
			() =>
				expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe("Qwen"),
			{ timeout: 10_000 },
		);
		await userEvent.unhover(chip);

		await userEvent.hover(badge);
		const card = page.getByTestId("composer-chat-only-card");
		await expect
			.element(card, { timeout: 10_000 })
			.toHaveTextContent(
				"This model can only chat" +
					"Coding tools are turned off for this model, so it can’t edit files or run commands." +
					"Turn on coding tools",
			);
		await page.getByTestId("composer-chat-only-turn-on-tools").click();

		await vi.waitFor(() => expect(openModelSettings).toHaveBeenCalledWith("qwen"));
		// The card's click stays out of the model picker.
		await expect.element(page.getByRole("option", { name: /Qwen/ })).not.toBeInTheDocument();
	});

	it("opens a chat-only model's coding tools from the keyboard", async () => {
		const openModelSettings = vi.fn(async () => undefined);
		await renderAgentPane({
			models: modelsWithLocalModel,
			plugins: [
				localSource({
					State: ({ children }) =>
						children(state({ modelIds: ["qwen"], chatOnlyModelIds: ["qwen"] })),
					openModelSettings,
				}),
			],
		});
		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		const badge = page.getByRole("button", { name: "Chat only" });
		await expect.element(badge, { timeout: 10_000 }).toBeVisible();

		(badge.element() as HTMLElement).focus();
		await userEvent.keyboard("{Enter}");
		const turnOnTools = page.getByRole("button", { name: "Turn on coding tools" });
		await expect.element(turnOnTools, { timeout: 10_000 }).toBeVisible();
		(turnOnTools.element() as HTMLElement).focus();
		await userEvent.keyboard("{Enter}");

		await vi.waitFor(() => expect(openModelSettings).toHaveBeenCalledWith("qwen"));
	});

	it("opens the source's settings section when it has no model deep link", async () => {
		await renderAgentPane({
			models: modelsWithLocalModel,
			plugins: [
				localSource({
					State: ({ children }) =>
						children(state({ modelIds: ["qwen"], chatOnlyModelIds: ["qwen"] })),
				}),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		const badge = page.getByTestId("composer-chat-only-badge");
		await expect.element(badge, { timeout: 10_000 }).toBeVisible();
		await userEvent.hover(badge);
		await page.getByTestId("composer-chat-only-turn-on-tools").click();

		await vi.waitFor(() => expect(window.location.hash).toContain("/settings/local-model-server"));
	});

	it("offers no link when the source has neither a deep link nor a settings section", async () => {
		await renderAgentPane({
			models: modelsWithLocalModel,
			plugins: [
				localSource(
					{
						State: ({ children }) =>
							children(state({ modelIds: ["qwen"], chatOnlyModelIds: ["qwen"] })),
					},
					{ settingsSection: null },
				),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		const badge = page.getByTestId("composer-chat-only-badge");
		await expect.element(badge, { timeout: 10_000 }).toBeVisible();
		await userEvent.hover(badge);
		await expect
			.element(page.getByTestId("composer-chat-only-card"), { timeout: 10_000 })
			.toBeVisible();
		await expect
			.element(page.getByTestId("composer-chat-only-turn-on-tools"))
			.not.toBeInTheDocument();
	});

	it("explains a model without tool calling, with nothing to turn on", async () => {
		const openModelSettings = vi.fn(async () => undefined);
		await renderAgentPane({
			models: modelsWithLocalModel,
			plugins: [
				localSource({
					State: ({ children }) =>
						children(
							state({
								modelIds: ["qwen"],
								chatOnlyModelIds: ["qwen"],
								lockedChatOnlyModelIds: ["qwen"],
							}),
						),
					openModelSettings,
				}),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		const badge = page.getByTestId("composer-chat-only-badge");
		await expect.element(badge, { timeout: 10_000 }).toBeVisible();
		await userEvent.hover(badge);
		await expect
			.element(page.getByTestId("composer-chat-only-card"), { timeout: 10_000 })
			.toHaveTextContent(
				"This model can only chat" +
					"It doesn’t support tool calling, so it can’t edit files or run commands.",
			);
		await expect
			.element(page.getByTestId("composer-chat-only-turn-on-tools"))
			.not.toBeInTheDocument();
	});

	it("keeps the same chip when switching from a chat-only model to one that calls tools", async () => {
		const gemma: ModelInfo = { ...qwen, modelId: "gemma", name: "Gemma" };
		await renderAgentPane({
			models: {
				...modelsWithLocalModel,
				models: { ...modelsWithLocalModel.models, [modelKey(gemma)]: gemma },
			},
			plugins: [
				localSource({
					State: ({ children }) =>
						children(state({ modelIds: ["qwen", "gemma"], chatOnlyModelIds: ["gemma"] })),
				}),
			],
		});
		const chip = page.getByTestId("kilo-model-selector-trigger");
		await chip.click();
		await page.getByRole("option", { name: /Gemma/ }).click();
		await expect
			.element(page.getByTestId("composer-chat-only-badge"), { timeout: 10_000 })
			.toBeVisible();
		const before = chip.element();

		await chip.click();
		await page.getByRole("option", { name: /Qwen/ }).click();

		await expect.element(chip, { timeout: 10_000 }).toHaveTextContent("Qwen");
		await expect.element(page.getByTestId("composer-chat-only-badge")).not.toBeInTheDocument();
		// A rebuilt trigger would make the closing picker flash at the wrong place.
		expect(chip.element()).toBe(before);
	});

	it("shows no chat-only badge for a model that calls tools", async () => {
		await renderAgentPane({
			models: modelsWithLocalModel,
			plugins: [
				localSource({
					State: ({ children }) => children(state({ modelIds: ["qwen"], chatOnlyModelIds: [] })),
				}),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		await expect
			.element(page.getByTestId("kilo-model-selector-trigger"), { timeout: 10_000 })
			.toHaveTextContent("Qwen");
		await expect.element(page.getByTestId("composer-chat-only-badge")).not.toBeInTheDocument();
		await expect
			.element(page.getByTestId("kilo-model-selector-trigger"))
			.toHaveAttribute("aria-label", "Select model");
	});

	it("dispatches a waiting prompt immediately when the user switches to a ready model", async () => {
		const loading = deferred();
		const prepare = vi.fn(() => loading.promise);
		const host = await renderAgentPane({
			models: {
				...TEST_MODELS,
				aiProviders: {
					...TEST_MODELS.aiProviders,
					...modelsWithLocalModel.aiProviders,
				},
				models: {
					...TEST_MODELS.models,
					...modelsWithLocalModel.models,
				},
			},
			plugins: [
				localSource({ State: ({ children }) => children(state({ modelIds: ["qwen"] })), prepare }),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId(`kilo-model-selector-rail-${LOCAL}`).click();
		await page.getByRole("option", { name: /Qwen/ }).click();
		await send("Switch while waiting");

		await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce(), { timeout: 10_000 });
		expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(0);

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId("kilo-model-selector-rail-acme").click();
		await page.getByRole("option", { name: /Deep Two/ }).click();

		await vi.waitFor(
			() => {
				const sent = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
				expect(sent).toHaveLength(1);
				expect(sent[0]?.body).toMatchObject({
					model: { providerID: "acme", modelID: "deep-2" },
				});
			},
			{ timeout: 10_000 },
		);
	});

	it("renders composer-banner contributions and switches the active composer model via Composer.selectModel", async () => {
		const web: PluginEntry = {
			register(sdk) {
				sdk.extensions.implement(ComposerBanner, "banner", {
					Component: ({ workSessionId }) => (
						<div data-qa-id="test-composer-banner">Banner for {workSessionId}</div>
					),
				});
			},
		};
		const bannerPlugin = {
			manifest: {
				manifestVersion: 1 as const,
				id: "test.banner",
				displayName: "Test Banner",
				version: "1.0.0",
				requires: { "kilo.chat/composer-banner": "optional" as const },
				contributes: {
					extensions: { "kilo.chat/composer-banner": [{ id: "banner" }] },
				},
			},
			web,
		};
		const host = await renderAgentPane({
			models: {
				...TEST_MODELS,
				aiProviders: {
					...TEST_MODELS.aiProviders,
					...modelsWithLocalModel.aiProviders,
				},
				models: {
					...TEST_MODELS.models,
					...modelsWithLocalModel.models,
				},
			},
			plugins: [
				bannerPlugin,
				localSource({ State: ({ children }) => children(state({ modelIds: ["qwen"] })) }),
			],
		});

		await expect.element(page.getByTestId("test-composer-banner")).toBeVisible();

		const composer = host.host.renderer.kernelSdk.domainObjects.get(Composer)!;
		const result = await composer.methods.selectModel({
			model: { aiProviderId: LOCAL, modelId: "qwen" },
		});
		expect(result).toEqual({ switched: true });
		await expect.element(page.getByTestId("kilo-model-selector-trigger")).toHaveTextContent("Qwen");
		expect(composer.getState().activeModel).toEqual({
			aiProviderId: LOCAL,
			modelId: "qwen",
		});
	});

	it("surfaces downloadable catalog models in the Local rail and search, with sign-in notices and inline quantization selection", async () => {
		const onSignInNotice = vi.fn();
		const selectCatalogQuantization = vi.fn(
			async (_catalogModelId: string, quantizationId: string) => ({
				modelId: quantizationId === "q8_0" ? "llama3-8b-q8-0" : "llama3-8b-q4-k-m",
			}),
		);
		await renderAgentPane({
			models: {
				...TEST_MODELS,
				aiProviders: {
					...TEST_MODELS.aiProviders,
					...modelsWithLocalModel.aiProviders,
				},
				models: {
					...TEST_MODELS.models,
					...modelsWithLocalModel.models,
				},
			},
			plugins: [
				localSource({
					State: ({ children }) =>
						children(
							state({
								modelIds: ["qwen"],
								catalogNotices: [
									{
										id: "anaconda",
										title: "Sign in to Anaconda",
										description: "Browse curated local models",
										actionLabel: "Sign in",
										onAction: onSignInNotice,
									},
								],
								catalogModels: [
									{
										id: "nvidia:llama3-8b",
										name: "Llama 3.1 8B",
										subtitle: "Meta · 8B",
										sourceTitle: "NVIDIA",
										sourceIcon: "nvidia",
										defaultQuantizationId: "q4_k_m",
										quantizations: [
											{
												id: "q4_k_m",
												label: "Q4_K_M",
												sizeBytes: 4_900_000_000,
												recommended: true,
												targetModelId: "llama3-8b-q4-k-m",
											},
											{
												id: "q8_0",
												label: "Q8_0",
												sizeBytes: 8_500_000_000,
												targetModelId: "llama3-8b-q8-0",
											},
										],
									},
									{
										id: "nvidia:qwen2-1.5b",
										name: "Qwen2.5 1.5B",
										subtitle: "Qwen · 1.5B",
										sourceTitle: "NVIDIA",
										sourceIcon: "nvidia",
										defaultQuantizationId: "q4_k_m",
										quantizations: [
											{
												id: "q4_k_m",
												label: "Q4_K_M",
												sizeBytes: 986_000_000,
												recommended: true,
												targetModelId: "qwen2-1.5b-q4-k-m",
											},
											{
												id: "q8_0",
												label: "Q8_0",
												sizeBytes: 1_650_000_000,
												targetModelId: "qwen2-1.5b-q8-0",
											},
										],
									},
								],
							}),
						),
					selectCatalogQuantization,
				}),
			],
		});

		// Cross-provider search by catalog source ("nvidia") finds NVIDIA catalog models.
		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByPlaceholder("Search models").fill("nvidia");
		await expect
			.element(page.getByTestId("kilo-model-section-available-to-download"))
			.toBeVisible();
		await expect
			.element(page.getByTestId("kilo-model-catalog-option-nvidia:llama3-8b"))
			.toBeVisible();

		// Clear search and switch to Local rail: shows Downloaded, Sign-in notice, NVIDIA logo, and Available to download.
		await page.getByPlaceholder("Search models").fill("");
		await page.getByTestId(`kilo-model-selector-rail-${LOCAL}`).click();
		await expect.element(page.getByTestId("kilo-model-section-downloaded")).toBeVisible();
		await expect
			.element(page.getByTestId("kilo-model-section-available-to-download"))
			.toBeVisible();
		await expect
			.element(page.getByTestId("kilo-model-selector-catalog-notice-anaconda"))
			.toBeVisible();
		await expect
			.element(page.getByTestId("kilo-model-catalog-source-icon-nvidia:llama3-8b"))
			.toBeVisible();

		// Dropdowns show only size (not quantization), have identical width, and show quantization on hover.
		const llamaTrigger = page.getByTestId("kilo-model-catalog-quant-trigger-nvidia:llama3-8b");
		const qwenTrigger = page.getByTestId("kilo-model-catalog-quant-trigger-nvidia:qwen2-1.5b");
		await expect.element(llamaTrigger).toHaveTextContent("4.9 GB");
		await expect.element(qwenTrigger).toHaveTextContent("986 MB");
		expect(Math.round(llamaTrigger.element().getBoundingClientRect().width)).toBe(
			Math.round(qwenTrigger.element().getBoundingClientRect().width),
		);

		await llamaTrigger.hover();
		await expect
			.element(page.getByTestId("kilo-model-catalog-quant-tooltip-nvidia:llama3-8b"))
			.toHaveTextContent("Q4_K_M");

		// Clicking the row directly starts downloading the default quantization and selects it.
		await page.getByTestId("kilo-model-catalog-option-nvidia:llama3-8b").click();
		await vi.waitFor(() =>
			expect(selectCatalogQuantization).toHaveBeenCalledWith(
				"nvidia:llama3-8b",
				"q4_k_m",
				expect.objectContaining({ workSessionId: expect.any(String) }),
			),
		);
		await expect
			.element(page.getByTestId("kilo-model-selector-trigger"))
			.toHaveTextContent("Llama 3.1 8B (Q4_K_M)");

		// Re-open picker and choose Q8_0 from the inline quantization dropdown.
		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId("kilo-model-catalog-quant-trigger-nvidia:llama3-8b").click();
		await page.getByTestId("kilo-model-catalog-quant-nvidia:llama3-8b-q8_0").click();
		await vi.waitFor(() =>
			expect(selectCatalogQuantization).toHaveBeenCalledWith(
				"nvidia:llama3-8b",
				"q8_0",
				expect.objectContaining({ workSessionId: expect.any(String) }),
			),
		);
		await expect
			.element(page.getByTestId("kilo-model-selector-trigger"))
			.toHaveTextContent("Llama 3.1 8B (Q8_0)");
	});

	it("keeps saying it waits for the model when a queue held for it is paused", async () => {
		const pendingModelId = "catalog:nvidia:qwen2-1.5b:q4_k_m";
		const selectCatalogQuantization = vi.fn(async () => ({ modelId: pendingModelId }));
		await renderAgentPane({
			models: {
				...TEST_MODELS,
				aiProviders: {
					...TEST_MODELS.aiProviders,
					...modelsWithLocalModel.aiProviders,
				},
				models: {
					...TEST_MODELS.models,
					...modelsWithLocalModel.models,
				},
			},
			plugins: [
				localSource({
					State: ({ children }) =>
						children(
							state({
								modelIds: ["qwen"],
								catalogModels: [
									{
										id: "nvidia:qwen2-1.5b",
										name: "Qwen2.5 1.5B",
										sourceTitle: "NVIDIA",
										sourceIcon: "nvidia",
										defaultQuantizationId: "q4_k_m",
										quantizations: [
											{
												id: "q4_k_m",
												label: "Q4_K_M",
												sizeBytes: 986_000_000,
												recommended: true,
												targetModelId: pendingModelId,
											},
										],
									},
								],
							}),
						),
					selectCatalogQuantization,
					prepare: () => new Promise<never>(() => {}),
				}),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId(`kilo-model-selector-rail-${LOCAL}`).click();
		await page.getByTestId("kilo-model-catalog-option-nvidia:qwen2-1.5b").click();
		await expect
			.element(page.getByTestId("kilo-model-selector-trigger"))
			.toHaveTextContent("Qwen2.5 1.5B (Q4_K_M)");

		await send("Hello local");
		const toggle = page.getByTestId("kilo-composer-queue-toggle");
		await expect.element(toggle).toHaveTextContent("1 queued · Waiting for model");

		// Pausing a held queue must not claim it is merely "Paused": nothing can be
		// sent or resumed until a ready model is chosen, and the button says so.
		await page.getByTestId("kilo-composer-queue-pause").click();
		await expect.element(toggle).toHaveTextContent("1 queued · Waiting for model");
		await expect.element(page.getByTestId("kilo-composer-queue-paused")).not.toBeInTheDocument();
		await expect
			.element(page.getByRole("button", { name: "Choose a model to send these" }))
			.toBeDisabled();
	});

	it("still offers a catalog model's uninstalled quantizations once another one is installed", async () => {
		const selectCatalogQuantization = vi.fn(async () => ({ modelId: "llama3-8b-q8-0" }));
		await renderAgentPane({
			models: {
				...TEST_MODELS,
				aiProviders: {
					...TEST_MODELS.aiProviders,
					...modelsWithLocalModel.aiProviders,
				},
				models: {
					...TEST_MODELS.models,
					...modelsWithLocalModel.models,
				},
			},
			plugins: [
				localSource({
					State: ({ children }) =>
						children(
							state({
								modelIds: ["qwen"],
								catalogModels: [
									{
										id: "nvidia:llama3-8b",
										name: "Llama 3.1 8B",
										sourceTitle: "NVIDIA",
										sourceIcon: "nvidia",
										defaultQuantizationId: "q4_k_m",
										quantizations: [
											{
												id: "q4_k_m",
												label: "Q4_K_M",
												sizeBytes: 4_900_000_000,
												recommended: true,
												targetModelId: "llama3-8b-q4-k-m",
												installedModelId: "llama3-8b-q4-k-m",
												pendingModelId: "catalog:nvidia:llama3-8b:q4_k_m",
											},
											{
												id: "q8_0",
												label: "Q8_0",
												sizeBytes: 8_500_000_000,
												targetModelId: "llama3-8b-q8-0",
											},
										],
									},
								],
							}),
						),
					selectCatalogQuantization,
				}),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId(`kilo-model-selector-rail-${LOCAL}`).click();
		const row = page.getByTestId("kilo-model-catalog-option-nvidia:llama3-8b");
		await expect.element(row).toBeVisible();
		// The installed size is gone from the row; the remaining one is what it offers.
		await expect
			.element(page.getByTestId("kilo-model-catalog-quant-badge-nvidia:llama3-8b"))
			.toHaveTextContent("8.5 GB");

		await row.click();
		await vi.waitFor(() =>
			expect(selectCatalogQuantization).toHaveBeenCalledWith(
				"nvidia:llama3-8b",
				"q8_0",
				expect.objectContaining({ workSessionId: expect.any(String) }),
			),
		);
	});

	it("shows the Local rail even when zero local models are installed yet", async () => {
		const onSignInNotice = vi.fn();
		await renderAgentPane({
			models: TEST_MODELS,
			plugins: [
				localSource({
					State: ({ children }) =>
						children(
							state({
								modelIds: [],
								catalogNotices: [
									{
										id: "anaconda",
										title: "Sign in to Anaconda",
										description: "Browse curated local models",
										actionLabel: "Sign in",
										onAction: onSignInNotice,
									},
								],
							}),
						),
				}),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId(`kilo-model-selector-rail-${LOCAL}`).click();
		await page.getByTestId("kilo-model-selector-catalog-notice-anaconda").click();
		expect(onSignInNotice).toHaveBeenCalledOnce();
	});

	it("sends a prompt queued for a downloading model on that model once it's installed, keeping it selected", async () => {
		await page.viewport(1200, 800);
		const PENDING = "catalog:nvidia:lfm3:q4_k_m";
		const INSTALLED = "lfm3-installed";
		let installed = false;
		const listeners = new Set<() => void>();
		const finished = deferred();
		const quantization = () =>
			installed
				? { targetModelId: INSTALLED, installedModelId: INSTALLED, pendingModelId: PENDING }
				: { targetModelId: PENDING };
		const prepare = vi.fn(async (modelId: string) => {
			if (modelId !== PENDING) return;
			await finished.promise;
			return { modelId: INSTALLED };
		});
		const host = await renderAgentPane({
			plugins: [
				localSource({
					State: ({ children }) => {
						useSyncExternalStore(
							(listener) => {
								listeners.add(listener);
								return () => listeners.delete(listener);
							},
							() => installed,
						);
						return children(
							state({
								modelIds: installed ? [INSTALLED] : [],
								catalogModels: [
									{
										id: "nvidia:lfm3",
										name: "LFM3-1.7B",
										defaultQuantizationId: "q4_k_m",
										quantizations: [
											{
												id: "q4_k_m",
												label: "Q4_K_M",
												sizeBytes: 1_000_000_000,
												...quantization(),
											},
										],
									},
								],
							}),
						);
					},
					selectCatalogQuantization: async () => ({ modelId: PENDING }),
					prepare,
				}),
			],
		});

		await page.getByTestId("kilo-model-selector-trigger").click();
		await page.getByTestId(`kilo-model-selector-rail-${LOCAL}`).click();
		await page.getByTestId("kilo-model-catalog-option-nvidia:lfm3").click();
		await send("Hey");
		await expect.element(page.getByTestId("kilo-composer-queue")).toBeVisible();

		// The download finishes: Kilo lists the installed model and the source reports it.
		const lfm3: ModelInfo = { ...qwen, modelId: INSTALLED, name: "LFM3-1.7B (Q4_K_M)" };
		const models = host.core.models();
		models.setState({
			...models.state,
			aiProviders: { ...models.state.aiProviders, ...modelsWithLocalModel.aiProviders },
			models: { ...models.state.models, [modelKey(lfm3)]: lfm3 },
		});
		installed = true;
		for (const listener of listeners) listener();
		// Kilo lists it before its weights finish loading: the pick must hold meanwhile.
		const composer = host.host.renderer.kernelSdk.domainObjects.get(Composer)!;
		await vi.waitFor(() =>
			expect(composer.getState().activeModel).toEqual({ aiProviderId: LOCAL, modelId: INSTALLED }),
		);
		expect(host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")).toHaveLength(0);
		finished.resolve();

		await vi.waitFor(() => {
			const sent = host.server.requestsTo("POST", "/session/ses_new_1/prompt_async");
			expect(sent).toHaveLength(1);
			expect(sent[0]?.body).toMatchObject({ model: { providerID: LOCAL, modelID: INSTALLED } });
		});
		await expect
			.element(page.getByTestId("kilo-model-selector-trigger"))
			.toHaveTextContent("LFM3-1.7B (Q4_K_M)");
	});
});
