import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { SettingsTargetProvider } from "@kilo-desktop/ui/components/settings-page-header";

import {
	codingToolsSettingKey,
	type LocalModel,
	type LocalModelSettings,
} from "../../contracts/index";
import { bootLocalInferenceHost } from "../../test/local-inference-host";
import {
	expandModel,
	renderSettings,
	usageSnapshot,
} from "../../test/render-local-model-server-settings";
import { LocalModelServerSettings } from "../settings/LocalModelServerSettings";

afterEach(() => {
	cleanup();
});

describe("ModelSettingsPanel", () => {
	it("shows and saves context length and temperature for an expanded model", async () => {
		const updateModel = vi.fn(async ({ id, settings }) => ({
			id,
			name: "Alpha 8B",
			path: "/models/alpha.gguf",
			available: true,
			addedAt: 1,
			settings,
		}));
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					settings: { contextLength: 8192, temperature: 0.4 },
				},
			],
			"models.update": updateModel,
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");
		const contextLength = screen.getByRole("group", { name: "Context length" }).getByRole("slider");
		const contextLengthInput = screen.getByLabelText("Context length in tokens");
		const temperature = screen.getByRole("group", { name: "Temperature" }).getByRole("slider");
		const temperatureInput = screen.getByLabelText("Temperature value");

		await expect
			.element(screen.getByRole("region", { name: "Alpha 8B model settings" }))
			.toBeVisible();
		await expect.element(contextLengthInput).toHaveValue(8192);
		await expect.element(contextLength).toHaveAttribute("aria-valuenow", "13");
		await expect.element(temperatureInput).toHaveValue(0.4);
		await expect.element(temperature).toHaveAttribute("aria-valuenow", "0.4");

		temperature.element().focus();
		await userEvent.keyboard("{ArrowRight}");

		await expect
			.poll(() => updateModel)
			.toHaveBeenCalledWith({
				id: "model-alpha",
				settings: { contextLength: 8192, temperature: 0.5 },
			});

		await expect.element(contextLength).toBeEnabled();
		contextLength.element().focus();
		await userEvent.keyboard("{ArrowRight}");

		await expect
			.poll(() => updateModel)
			.toHaveBeenLastCalledWith({
				id: "model-alpha",
				settings: { contextLength: 16384, temperature: 0.5 },
			});
		await expect.element(contextLengthInput).toHaveValue(16384);

		await contextLengthInput.fill("12288");
		contextLengthInput.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.poll(() => updateModel)
			.toHaveBeenLastCalledWith({
				id: "model-alpha",
				settings: { contextLength: 12288, temperature: 0.5 },
			});

		await temperatureInput.fill("0.7");
		temperatureInput.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.poll(() => updateModel)
			.toHaveBeenLastCalledWith({
				id: "model-alpha",
				settings: { contextLength: 12288, temperature: 0.7 },
			});
	});

	it("shows llama.cpp defaults as automatic values and can reset an override", async () => {
		const updateModel = vi.fn(
			async ({ id, settings }: { id: string; settings: LocalModelSettings }) => ({
				id,
				name: "Alpha 8B",
				path: "/models/alpha.gguf",
				available: true,
				addedAt: 1,
				settings,
			}),
		);
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
				},
			],
			"models.update": updateModel,
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");
		const contextLength = screen.getByLabelText(
			"Context length in tokens, automatic: 64K (default)",
		);
		const temperature = screen.getByLabelText("Temperature value, automatic: 0.8");
		const maxTokens = screen.getByLabelText("Max tokens value, automatic: Unlimited");

		await expect.element(contextLength).toHaveValue(null);
		await expect.element(contextLength).toHaveAttribute("placeholder", "64K (default)");
		await expect.element(temperature).toHaveValue(null);
		await expect.element(temperature).toHaveAttribute("placeholder", "0.8");
		await expect.element(maxTokens).toHaveValue(null);
		await expect.element(maxTokens).toHaveAttribute("placeholder", "Unlimited");
		await expect.element(screen.getByText("Automatic", { exact: true })).not.toBeInTheDocument();

		await temperature.fill("0.6");
		temperature.element().blur();
		await expect
			.poll(() => updateModel)
			.toHaveBeenLastCalledWith({ id: "model-alpha", settings: { temperature: 0.6 } });

		await screen.getByRole("button", { name: "Reset Temperature to automatic" }).click();
		await expect
			.poll(() => updateModel)
			.toHaveBeenLastCalledWith({ id: "model-alpha", settings: {} });
	});

	it("keeps settings interactive and serializes changes while autosaving", async () => {
		let resolveFirstSave: ((model: LocalModel) => void) | undefined;
		let saveCount = 0;
		const updateModel = vi.fn(({ id, settings }: { id: string; settings: LocalModelSettings }) => {
			saveCount += 1;
			const model = {
				id,
				name: "Alpha 8B",
				path: "/models/alpha.gguf",
				available: true,
				addedAt: 1,
				settings,
			};
			if (saveCount > 1) return Promise.resolve(model);
			return new Promise<LocalModel>((resolve) => {
				resolveFirstSave = resolve;
			});
		});
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					settings: { contextLength: 4096, temperature: 0.4 },
				},
			],
			"models.update": updateModel,
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");
		const temperature = screen.getByLabelText("Temperature value");
		const contextLength = screen.getByLabelText("Context length in tokens");

		await temperature.fill("0.6");
		temperature.element().blur();
		await expect.poll(() => updateModel).toHaveBeenCalledTimes(1);
		await expect.element(temperature).toBeEnabled();
		await expect.element(contextLength).toBeEnabled();

		await contextLength.fill("8192");
		contextLength.element().blur();
		expect(updateModel).toHaveBeenCalledTimes(1);

		const firstSettings = updateModel.mock.calls[0]?.[0].settings;
		resolveFirstSave?.({
			id: "model-alpha",
			name: "Alpha 8B",
			path: "/models/alpha.gguf",
			available: true,
			addedAt: 1,
			settings: firstSettings,
		});
		await expect.poll(() => updateModel).toHaveBeenCalledTimes(2);
		expect(updateModel).toHaveBeenLastCalledWith({
			id: "model-alpha",
			settings: { contextLength: 8192, temperature: 0.6 },
		});
	});

	it("groups model settings into tabs that flag customized values", async () => {
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					settings: { topP: 0.9, topK: 50 },
				},
			],
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		const details = await expandModel(baseElement, "model-alpha");
		const general = details.getByRole("tab", { name: "General" });
		const sampling = details.getByRole("tab", { name: /^Sampling/ });
		const advanced = details.getByRole("tab", { name: "Advanced" });

		await expect.element(general).toHaveAttribute("aria-selected", "true");
		await expect.element(sampling).toHaveAttribute("aria-selected", "false");
		await expect.element(advanced).toHaveAttribute("aria-selected", "false");
		await expect.element(sampling).toHaveAccessibleName("Sampling, 2 customized");
		await expect.element(general).toHaveAccessibleName("General");
		await expect
			.element(
				screen.getByText(
					"Gives this model Kilo’s coding instructions and tools so it can edit files and run commands. Turn off for faster, chat-only replies; workspace instructions (AGENTS.md) are still included, trimmed to fit the context length.",
				),
			)
			.toBeVisible();
		await expect
			.element(screen.getByText("Larger contexts use more memory and may reduce generation speed."))
			.not.toBeInTheDocument();

		await screen.getByRole("button", { name: "About Context length" }).hover();
		await expect
			.element(screen.getByText("Larger contexts use more memory and may reduce generation speed."))
			.toBeVisible();

		await sampling.click();

		await expect.element(sampling).toHaveAttribute("aria-selected", "true");
		await expect.element(screen.getByLabelText("Top P value")).toHaveValue(0.9);
		await expect
			.element(screen.getByLabelText(/^Context length in tokens/))
			.not.toBeInTheDocument();

		await screen.getByRole("button", { name: "Reset Top K to automatic" }).click();
		await expect.element(sampling).toHaveAccessibleName("Sampling, 1 customized");
	});

	it("shows and saves an expanded model's llama.cpp sampling settings", async () => {
		const updateModel = vi.fn(async ({ id, settings }) => ({
			id,
			name: "Alpha 8B",
			path: "/models/alpha.gguf",
			available: true,
			addedAt: 1,
			settings,
		}));
		const initialSettings = {
			topP: 0.9,
			topK: 64,
			minP: 0.05,
			repeatPenalty: 1.1,
			presencePenalty: 0.2,
			maxResponseTokens: 2048,
		};
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					settings: initialSettings,
				},
			],
			"models.update": updateModel,
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");
		await expect.element(screen.getByLabelText("Max tokens value")).toHaveValue(2048);
		await screen.getByRole("tab", { name: /^Sampling/ }).click();

		await expect.element(screen.getByLabelText("Top P value")).toHaveValue(0.9);
		await expect.element(screen.getByLabelText("Top K value")).toHaveValue(64);
		await expect.element(screen.getByLabelText("Min P value")).toHaveValue(0.05);
		await expect.element(screen.getByLabelText("Repetition penalty value")).toHaveValue(1.1);
		await expect.element(screen.getByLabelText("Presence penalty value")).toHaveValue(0.2);

		const topP = screen.getByRole("group", { name: "Top P" }).getByRole("slider");
		topP.element().focus();
		await userEvent.keyboard("{ArrowRight}");

		await expect
			.poll(() => updateModel)
			.toHaveBeenLastCalledWith({
				id: "model-alpha",
				settings: { ...initialSettings, topP: 0.91 },
			});

		await screen.getByRole("tab", { name: /^General/ }).click();
		const maxTokens = screen.getByLabelText("Max tokens value");
		await maxTokens.fill("4096");
		maxTokens.element().focus();
		await userEvent.keyboard("{Enter}");

		await expect
			.poll(() => updateModel)
			.toHaveBeenLastCalledWith({
				id: "model-alpha",
				settings: { ...initialSettings, topP: 0.91, maxResponseTokens: 4096 },
			});
	});

	it("saves whether an expanded model receives coding tools and instructions", async () => {
		const updateModel = vi.fn(async ({ id, settings }) => ({
			id,
			name: "Alpha 8B",
			path: "/models/alpha.gguf",
			available: true,
			addedAt: 1,
			settings,
		}));
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
				},
			],
			"models.update": updateModel,
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");
		const contextAndTools = screen.getByRole("switch", {
			name: "Coding tools and instructions",
		});

		await expect.element(contextAndTools).toHaveAttribute("aria-checked", "true");
		await contextAndTools.click();

		await expect.element(contextAndTools).toHaveAttribute("aria-checked", "false");
		await expect
			.poll(() => updateModel)
			.toHaveBeenCalledWith({
				id: "model-alpha",
				settings: { includeKiloContext: false },
			});
	});

	it("expands a model and focuses its coding tools switch when Settings opens to it", async () => {
		const target = codingToolsSettingKey("org/beta.v2");
		const onReached = vi.fn();
		const host = await bootLocalInferenceHost({
			handlers: {
				"models.list": async () => [
					{ id: "model-alpha", name: "Alpha 8B", path: "/a.gguf", available: true, addedAt: 1 },
					{
						id: "org/beta.v2",
						name: "Beta 4B",
						path: "/b.gguf",
						available: true,
						addedAt: 2,
						settings: { includeKiloContext: false },
					},
				],
				"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
				"usage.get": async () => usageSnapshot,
			},
			search: { setting: target },
		});
		const { baseElement } = host.render(
			<SettingsTargetProvider value={{ target, onReached }}>
				<LocalModelServerSettings />
			</SettingsTargetProvider>,
		);
		const screen = page.elementLocator(baseElement);
		const details = screen.getByTestId("local-model-details-org/beta.v2");
		const codingTools = details.getByRole("switch", { name: "Coding tools and instructions" });

		await expect.element(codingTools).toHaveFocus();
		await expect.element(codingTools).toHaveAttribute("aria-checked", "false");
		expect(onReached).toHaveBeenCalled();
		await expect
			.element(screen.getByTestId("local-model-details-model-alpha"))
			.not.toBeInTheDocument();
	});

	it("still focuses the coding tools switch when the list loads after Settings gave up on it", async () => {
		const target = codingToolsSettingKey("org/beta.v2");
		let listModels!: (models: LocalModel[]) => void;
		const modelsListed = new Promise<LocalModel[]>((resolve) => {
			listModels = resolve;
		});
		const host = await bootLocalInferenceHost({
			handlers: {
				"models.list": () => modelsListed,
				"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
				"usage.get": async () => usageSnapshot,
			},
			search: { setting: target },
		});
		const settingsPage = (value: { target: string | null; onReached: () => void }) => (
			<SettingsTargetProvider value={value}>
				<LocalModelServerSettings />
			</SettingsTargetProvider>
		);
		const { baseElement, rerender } = host.render(settingsPage({ target, onReached: () => {} }));
		const screen = page.elementLocator(baseElement);
		await expect.element(screen.getByRole("heading", { name: "Models" })).toBeVisible();

		// The shell's wait for the row ran out before the model list arrived.
		await host.setSearch({});
		rerender(host.wrap(settingsPage({ target: null, onReached: () => {} })));
		listModels([
			{ id: "model-alpha", name: "Alpha 8B", path: "/a.gguf", available: true, addedAt: 1 },
			{ id: "org/beta.v2", name: "Beta 4B", path: "/b.gguf", available: true, addedAt: 2 },
		]);

		const codingTools = screen
			.getByTestId("local-model-details-org/beta.v2")
			.getByRole("switch", { name: "Coding tools and instructions" });
		await expect.element(codingTools).toHaveFocus();
	});

	it("saves pasted llama.cpp extra arguments for an expanded model", async () => {
		const updateModel = vi.fn(async ({ id, settings }) => ({
			id,
			name: "Alpha 8B",
			path: "/models/alpha.gguf",
			available: true,
			addedAt: 1,
			settings,
		}));
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					settings: { llamaFlags: { "flash-attn": "on" } },
				},
			],
			"models.update": updateModel,
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");
		await screen.getByRole("tab", { name: /^Advanced/ }).click();
		const extraArguments = screen.getByLabelText("Extra Arguments");

		await expect.element(extraArguments).toHaveValue("--flash-attn on");
		await expect
			.element(
				screen.getByText(
					"Paste llama.cpp flags exactly as you would on the command line. Matching values override the model settings in the other tabs; app-managed flags are refused.",
				),
			)
			.toBeVisible();
		await extraArguments.fill(
			"--kv-unified --swa-full --flash-attn on --n-gpu-layers 99 --cache-ram -1 --ctx-size 16384 --temp 0.4",
		);
		extraArguments.element().blur();

		await expect
			.poll(() => updateModel)
			.toHaveBeenCalledWith({
				id: "model-alpha",
				settings: {
					llamaFlags: {
						"cache-ram": "-1",
						"ctx-size": "16384",
						"flash-attn": "on",
						"kv-unified": "true",
						"n-gpu-layers": "99",
						"swa-full": "true",
						temp: "0.4",
					},
				},
			});
	});

	it("reflects a model's active launch recipe across General, Sampling, and Advanced tabs", async () => {
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-qwen",
					name: "Qwen 3.8 27B",
					path: "/models/qwen.gguf",
					available: true,
					addedAt: 1,
					launchRecipe: {
						title: "NVIDIA recipe",
						contextLength: 163_840,
						sampling: {
							temperature: 0.6,
							topP: 0.9,
							topK: 20,
							minP: 0.02,
							repeatPenalty: 1.1,
							presencePenalty: 0.5,
						},
						llamaFlags: {
							"flash-attn": "on",
							"spec-type": "draft-dflash",
							"spec-draft-model": "/models/draft.gguf",
						},
					},
				},
			],
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-qwen");

		await expect
			.element(screen.getByTestId("local-model-settings-recipe-summary"))
			.toHaveTextContent("Defaults from NVIDIA recipe. Any value you change overrides the recipe.");
		await expect
			.element(screen.getByLabelText("Context length in tokens, automatic: 160K (default)"))
			.toHaveAttribute("placeholder", "160K (default)");
		await expect
			.element(screen.getByLabelText("Temperature value, automatic: 0.6"))
			.toHaveAttribute("placeholder", "0.6");

		await screen.getByRole("tab", { name: /^Sampling/ }).click();
		await expect
			.element(screen.getByLabelText("Top P value, automatic: 0.9"))
			.toHaveAttribute("placeholder", "0.9");
		await expect
			.element(screen.getByLabelText("Top K value, automatic: 20"))
			.toHaveAttribute("placeholder", "20");
		await expect
			.element(screen.getByLabelText("Min P value, automatic: 0.02"))
			.toHaveAttribute("placeholder", "0.02");
		await expect
			.element(screen.getByLabelText("Repetition penalty value, automatic: 1.1"))
			.toHaveAttribute("placeholder", "1.1");
		await expect
			.element(screen.getByLabelText("Presence penalty value, automatic: 0.5"))
			.toHaveAttribute("placeholder", "0.5");

		await screen.getByRole("tab", { name: /^Advanced/ }).click();
		const recipeArguments = screen.getByTestId("local-model-settings-recipe-arguments");
		await expect.element(recipeArguments).toBeVisible();
		expect(recipeArguments.element().textContent).toBe(
			"--flash-attn on\n--spec-draft-model /models/draft.gguf\n--spec-type draft-dflash",
		);
		await expect.element(screen.getByLabelText("Extra Arguments")).toHaveValue("");
	});

	it("warns while the context length is above the model's maximum", async () => {
		const updateModel = vi.fn(
			async ({ id, settings }: { id: string; settings: LocalModelSettings }) => ({
				id,
				name: "Alpha 8B",
				path: "/models/alpha.gguf",
				available: true,
				addedAt: 1,
				maxContextLength: 8192,
				settings,
			}),
		);
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					maxContextLength: 8192,
				},
			],
			"models.update": updateModel,
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");
		const contextLength = screen.getByLabelText(
			"Context length in tokens, automatic: 8K (default)",
		);
		const warning = screen.getByTestId("local-model-settings-context-length-warning");
		await expect.element(warning).not.toBeInTheDocument();

		await contextLength.fill("16384");
		contextLength.element().blur();

		await expect.element(warning).toMatchTextContent(/maximum of 8,192 tokens/);
		await screen.getByRole("button", { name: "Reset Context length to automatic" }).click();
		await expect.element(warning).not.toBeInTheDocument();
	});

	it("shows and warns about the context a raw flag runs the model with", async () => {
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					maxContextLength: 8192,
					settings: { llamaFlags: { "ctx-size": "16384" } },
				},
			],
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");

		await expect
			.element(screen.getByLabelText("Context length in tokens, automatic: 16K (default)"))
			.toHaveAttribute("placeholder", "16K (default)");
		await expect
			.element(screen.getByTestId("local-model-settings-context-length-warning"))
			.toMatchTextContent(/maximum of 8,192 tokens/);
	});

	it("warns when a recipe runs the model above its maximum", async () => {
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					maxContextLength: 8192,
					launchRecipe: { title: "Tuned", contextLength: 32_768 },
				},
			],
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");

		await expect
			.element(screen.getByTestId("local-model-settings-context-length-warning"))
			.toMatchTextContent(/maximum of 8,192 tokens/);
	});

	it("shows no context warning when the model's maximum is unknown", async () => {
		const { baseElement } = await renderSettings({
			"models.list": async () => [
				{
					id: "model-alpha",
					name: "Alpha 8B",
					path: "/models/alpha.gguf",
					available: true,
					addedAt: 1,
					settings: { contextLength: 1_048_576 },
				},
			],
			"status.get": async () => ({ status: "ready", loadedModelIds: [] }),
			"usage.get": async () => usageSnapshot,
		});
		const screen = page.elementLocator(baseElement);
		await expandModel(baseElement, "model-alpha");

		await expect.element(screen.getByLabelText("Context length in tokens")).toHaveValue(1_048_576);
		await expect
			.element(screen.getByTestId("local-model-settings-context-length-warning"))
			.not.toBeInTheDocument();
	});
});
