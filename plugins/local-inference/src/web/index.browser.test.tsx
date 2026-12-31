import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { definePlugin, type KernelLogger } from "@kilo-desktop/kernel";
import { createTestKernelPair } from "@kilo-desktop/kernel/testing";
import { KernelProvider, useExtensions } from "@kilo-desktop/kernel/web";
import {
	ComposerBanner,
	ModelSource,
	TranscriptItem,
	type ComposerContext,
	type ModelSourceState,
} from "@kilo-desktop/plugin-chat/contracts";
import { modelKey } from "@kilo-desktop/plugin-core/contracts";
import { SettingsSection, StatusBarItem } from "@kilo-desktop/plugin-shell/contracts";
import { TooltipProvider } from "@kilo-desktop/ui/components/tooltip";

import manifest from "../../plugin.json";
import {
	LOCAL_AI_PROVIDER_ID,
	LOCAL_INFERENCE_DEFINITIONS,
	type LocalInferenceHardwareProfile,
	type LocalModel,
	type ModelCatalog,
	type ModelDownload,
} from "../contracts/index";
import {
	ANACONDA_CATALOG,
	bootLocalInferenceHost,
	type LocalInferenceHostOptions,
} from "../test/local-inference-host";
import { localInferenceWebEntry, LocalModelServerSettings } from "./index";
import { LocalModelLoadingToast } from "./LocalModelLoadingToast";
import { pendingCatalogModelId } from "./PickerDownloadTracker";

const WAIT = { timeout: 10_000 };

const MODEL: LocalModel = {
	id: "qwen-1",
	name: "Qwen 3 (Q4_K_M)",
	path: "/models/qwen.gguf",
	available: true,
	addedAt: 1,
	catalog: { modelId: "qwen", quantizationId: "q4" },
};

function boot(handlers: LocalInferenceHostOptions["handlers"] = {}) {
	return bootLocalInferenceHost({
		handlers,
		webEntry: localInferenceWebEntry,
	});
}

function SourceProbe() {
	const [source] = useExtensions(ModelSource);
	const { State } = source!.implementation!;
	return (
		<State>
			{(state) => (
				<div data-qa-id="source-probe">
					{state.pending
						? "pending"
						: `${state.status?.status}:${state.modelIds.join(",")}|chat-only:${(state.chatOnlyModelIds ?? []).join(",")}|locked:${(state.lockedChatOnlyModelIds ?? []).join(",")}`}
				</div>
			)}
		</State>
	);
}

describe("kilo.local-inference's renderer entry", () => {
	it("contributes the Local Model Server settings section and loading toast", async () => {
		const host = await boot();

		expect(host.renderer.extensions.list(SettingsSection).map((entry) => entry.key)).toEqual([
			"kilo.local-inference/local-model-server",
		]);
		expect(host.renderer.extensions.list(StatusBarItem).map((entry) => entry.key)).toEqual([
			"kilo.local-inference/model-loading",
		]);
	});

	it("is the composer's model source: state, chat-only models (and why), start and prepare", async () => {
		const connect = vi.fn(async () => ({ ok: true }));
		const prepare = vi.fn(async () => ({ ok: true }));
		const host = await boot({ connect, prepare });
		const [source] = host.renderer.extensions.list(ModelSource);
		expect(source!.metadata).toEqual({
			aiProviderId: "kilo-desktop-model-server",
			title: "Local Model Server",
			settingsSection: "local-model-server",
		});

		host.render(<SourceProbe />);
		await expect
			.element(page.getByTestId("source-probe"), WAIT)
			.toHaveTextContent("idle:|chat-only:|locked:");
		await host.update({
			status: { status: "ready", loadedModelIds: [] },
			models: [MODEL, { ...MODEL, id: "gone", available: false }],
		});
		await expect
			.element(page.getByTestId("source-probe"), WAIT)
			.toHaveTextContent("ready:qwen-1|chat-only:|locked:");
		await host.update({
			models: [
				{ ...MODEL, settings: { includeKiloContext: true } },
				{ ...MODEL, id: "llama-1", settings: { includeKiloContext: false } },
				{ ...MODEL, id: "gemma-1", catalog: { ...MODEL.catalog!, toolCalling: false } },
				{ ...MODEL, id: "imported-1", catalog: undefined },
			],
		});
		await expect
			.element(page.getByTestId("source-probe"), WAIT)
			.toHaveTextContent(
				"ready:qwen-1,llama-1,gemma-1,imported-1|chat-only:llama-1,gemma-1|locked:gemma-1",
			);

		await source!.implementation!.start!();
		await source!.implementation!.prepare!("qwen-1");
		expect(connect).toHaveBeenCalledOnce();
		expect(prepare).toHaveBeenCalledWith({ modelId: "qwen-1" });
	});

	it("opens a model's settings at its coding tools for the composer", async () => {
		const host = await boot();
		const [source] = host.renderer.extensions.list(ModelSource);

		await source!.implementation!.openModelSettings!("org/qwen.v1");

		expect(host.settingsOpened).toEqual(["local-model-server"]);
		expect(host.settingTargets).toEqual(["kilo.local-inference/model.org/qwen.v1.coding-tools"]);
	});

	it("shows a loading toast while a model loads for a prompt", async () => {
		const host = await boot();
		const [item] = host.renderer.extensions.list(StatusBarItem);
		const implementation = item!.implementation!;
		if (implementation.kind !== "view") throw new Error("Expected a status bar view.");
		const Toast = implementation.Component;
		host.render(<Toast />);

		await host.update({
			models: [MODEL],
			status: { status: "loading-model", modelId: "qwen-1", loadedModelIds: [] },
		});

		await expect.element(page.getByText("Loading model..."), WAIT).toBeVisible();
		await expect.element(page.getByText("Qwen 3", { exact: true })).toBeVisible();
		await host.update({ status: { status: "ready", loadedModelIds: ["qwen-1"] } });
		await expect.element(page.getByText("Loading model..."), WAIT).not.toBeInTheDocument();
	});

	it("exposes compatible catalog models, shows origin-only download banner, awaits download in prepare, and posts a Switch model toast", async () => {
		const hardware: LocalInferenceHardwareProfile = {
			name: "Apple M3 Max",
			kind: "unified-memory",
			accelerator: "metal",
			memoryTotalBytes: 64 * 1024 ** 3,
			systemMemoryTotalBytes: 64 * 1024 ** 3,
			memoryBandwidthGBps: 400,
		};
		const catalog: ModelCatalog = {
			total: 2,
			models: [
				{
					id: "qwen3-8b",
					name: "Qwen3 8B",
					description: "Coding & chat model",
					numParameters: 8_000_000_000,
					modelType: "Text Generation",
					publisher: "Alibaba",
					libraryName: "gguf",
					license: "apache-2.0",
					contextWindowSize: 32_768,
					tags: ["chat"],
					capabilities: { chat: true, embedding: false, vision: false, toolCalling: true },
					quantizations: [
						{
							id: "q4_k_m",
							method: "Q4_K_M",
							sizeBytes: 5_000_000_000,
							sha256: "a".repeat(64),
						},
						{
							id: "q8_0",
							method: "Q8_0",
							sizeBytes: 8_500_000_000,
							sha256: "b".repeat(64),
						},
					],
				},
				{
					id: "bge-embed",
					name: "BGE Embedding",
					description: "Embeddings only",
					numParameters: 500_000_000,
					modelType: "Feature Extraction",
					publisher: "BAAI",
					libraryName: "gguf",
					license: "mit",
					contextWindowSize: 8_192,
					tags: ["embedding"],
					capabilities: { chat: false, embedding: true, vision: false },
					quantizations: [
						{
							id: "q4_k_m",
							method: "Q4_K_M",
							sizeBytes: 400_000_000,
							sha256: "c".repeat(64),
						},
					],
				},
			],
		};

		const selectModel = vi.fn(async () => ({ switched: true }));

		const startDownload = vi.fn(
			async (input: {
				source?: string;
				modelId: string;
				quantizationId: string;
			}): Promise<ModelDownload> => ({
				...(input.source ? { source: input.source } : {}),
				modelId: input.modelId,
				quantizationId: input.quantizationId,
				status: "downloading",
				transferredBytes: 2_100_000_000,
				totalBytes: 5_000_000_000,
				percentage: 42,
			}),
		);
		const cancelDownload = vi.fn(
			async (input: {
				source?: string;
				modelId: string;
				quantizationId: string;
			}): Promise<ModelDownload> => ({
				...(input.source ? { source: input.source } : {}),
				modelId: input.modelId,
				quantizationId: input.quantizationId,
				status: "cancelled",
				transferredBytes: 2_100_000_000,
				totalBytes: 5_000_000_000,
				percentage: 42,
			}),
		);
		const prepare = vi.fn(async () => ({ ok: true }));

		const host = await bootLocalInferenceHost({
			webEntry: localInferenceWebEntry,
			handlers: {
				hardwareProfile: async () => hardware,
				listCatalog: async () => catalog,
				resolveCatalogAccess: async () => undefined,
				startDownload,
				cancelDownload,
				prepare,
			},
			initialState: {
				catalogs: [
					ANACONDA_CATALOG,
					{
						source: "kilo.nvidia/nvidia-models",
						title: "NVIDIA",
						access: { status: "signed-out" },
					},
				],
			},
			kiloModels: {
				ready: true,
				followingAccount: false,
				aiProviders: {},
				models: {},
				defaults: {},
				preferences: {
					byAgent: {},
					variants: {},
					recent: [],
					favorites: [],
					autoFreeModels: true,
				},
				gatewayCatalog: {
					details: [],
					fetchedAt: null,
				},
			},
			composer: {
				initialState: {
					focusedWorkSessionId: "wses_1",
					activeModel: { aiProviderId: "anthropic", modelId: "claude-sonnet" },
					waitingOnModel: null,
				},
				selectModel,
			},
		});
		const modelsProvider = host.kiloModels!;
		const composerProvider = host.composer!;

		const [source] = host.renderer.extensions.list(ModelSource);
		const [banner] = host.renderer.extensions.list(ComposerBanner);
		const [transcriptItem] = host.renderer.extensions.list(TranscriptItem);
		const [statusItem] = host.renderer.extensions.list(StatusBarItem);
		expect(banner).toBeDefined();
		expect(transcriptItem).toBeDefined();
		const BannerComponent = banner!.implementation!.Component;
		const TranscriptState = transcriptItem!.implementation!.State;
		const ToastComponent =
			statusItem!.implementation!.kind === "view"
				? statusItem!.implementation!.Component
				: () => null;
		const SourceState = source!.implementation!.State;

		const newSessionCtx: ComposerContext = {
			workSessionId: null,
			chatId: null,
			directory: null,
			workspaceId: null,
			workspaceFolders: [],
		};
		const createdChatCtx: ComposerContext = {
			workSessionId: "wses_1",
			chatId: "ses_1",
			directory: "/app",
			workspaceId: "ws_1",
			workspaceFolders: [],
		};
		const siblingChatCtx: ComposerContext = {
			workSessionId: "wses_2",
			chatId: "ses_2",
			directory: "/app",
			workspaceId: "ws_1",
			workspaceFolders: [],
		};

		let latestSourceState: ModelSourceState | null = null;
		host.render(
			<>
				<ToastComponent />
				<SourceState>
					{(s) => {
						latestSourceState = s;
						return (
							<div data-qa-id="catalog-probe">
								models:{(s.catalogModels ?? []).map((m) => m.name).join(",")}|notices:
								{(s.catalogNotices ?? []).map((n) => n.title).join(",")}
							</div>
						);
					}}
				</SourceState>
				<div data-qa-id="banner-new-session">
					<BannerComponent {...newSessionCtx} />
				</div>
				<div data-qa-id="banner-created-chat">
					<BannerComponent {...createdChatCtx} />
				</div>
				<div data-qa-id="banner-sibling-chat">
					<BannerComponent {...siblingChatCtx} />
				</div>
				<div data-qa-id="transcript-created-chat">
					<TranscriptState context={createdChatCtx}>
						{(entries) => entries.map((e) => <div key={e.id}>{e.node}</div>)}
					</TranscriptState>
				</div>
				<div data-qa-id="transcript-sibling-chat">
					<TranscriptState context={siblingChatCtx}>
						{(entries) => entries.map((e) => <div key={e.id}>{e.node}</div>)}
					</TranscriptState>
				</div>
			</>,
		);

		// Filters out BGE Embedding, exposes Qwen3 8B + Sign in to NVIDIA notice.
		await expect
			.element(page.getByTestId("catalog-probe"), WAIT)
			.toHaveTextContent("models:Qwen3 8B|notices:Sign in to NVIDIA");
		const catalogEntry = latestSourceState!.catalogModels![0]!;
		expect(catalogEntry.sourceTitle).toBe("Anaconda");
		expect(catalogEntry.sourceIcon).toBe("anaconda");
		expect(catalogEntry.defaultQuantizationId).toBe("q4_k_m");
		expect(catalogEntry.quantizations.map((q) => q.id)).toEqual(["q4_k_m", "q8_0"]);

		// Select Qwen3 8B from New Session composer -> starts background download & shows banner only in New Session.
		const selected = await source!.implementation!.selectCatalogQuantization!(
			catalogEntry.id,
			"q4_k_m",
			newSessionCtx,
		);
		expect(startDownload).toHaveBeenCalledWith(
			expect.objectContaining({
				source: ANACONDA_CATALOG.source,
				modelId: "qwen3-8b",
				quantizationId: "q4_k_m",
			}),
		);
		await host.update({
			downloads: [
				{
					source: ANACONDA_CATALOG.source,
					modelId: "qwen3-8b",
					quantizationId: "q4_k_m",
					status: "downloading",
					transferredBytes: 2_100_000_000,
					totalBytes: 5_000_000_000,
					percentage: 42,
				},
			],
		});

		await expect
			.element(
				page.getByTestId("banner-new-session").getByTestId("local-model-download-banner"),
				WAIT,
			)
			.toHaveTextContent("Downloading Qwen3 8B (Q4_K_M) · 42% (2 GB / 4.7 GB)");
		await expect
			.element(page.getByTestId("banner-sibling-chat").getByTestId("local-model-download-banner"))
			.not.toBeInTheDocument();

		// When New Session creates chat ses_1, banner migrates to ses_1!
		act(() => {
			composerProvider.emit("draft-chat-created", {
				workSessionId: "wses_1",
				chatId: "ses_1",
				fromNewSession: true,
			});
		});
		await expect
			.element(
				page.getByTestId("banner-created-chat").getByTestId("local-model-download-banner"),
				WAIT,
			)
			.toHaveTextContent("Downloading Qwen3 8B (Q4_K_M) · 42% (2 GB / 4.7 GB)");
		await expect
			.element(page.getByTestId("banner-new-session").getByTestId("local-model-download-banner"))
			.not.toBeInTheDocument();
		await expect
			.element(
				page
					.getByTestId("transcript-created-chat")
					.getByTestId("local-model-chat-download-downloading"),
				WAIT,
			)
			.toBeVisible();
		await expect
			.element(
				page
					.getByTestId("transcript-sibling-chat")
					.getByTestId("local-model-chat-download-downloading"),
			)
			.not.toBeInTheDocument();

		// prepare(pendingModelId) waits until download completes AND kilo.core/models registers it, then calls server.prepare.
		const preparePromise = source!.implementation!.prepare!(selected.modelId);
		let prepareResolved = false;
		void preparePromise.then(() => {
			prepareResolved = true;
		});

		const installedModel: LocalModel = {
			id: "qwen3-8b-installed",
			name: "Qwen3 8B (Q4_K_M)",
			path: "/models/qwen3-8b.gguf",
			available: true,
			addedAt: 2,
			catalog: {
				source: ANACONDA_CATALOG.source,
				modelId: "qwen3-8b",
				quantizationId: "q4_k_m",
			},
		};
		await host.update({
			models: [installedModel],
			downloads: [
				{
					source: ANACONDA_CATALOG.source,
					modelId: "qwen3-8b",
					quantizationId: "q4_k_m",
					status: "completed",
					transferredBytes: 5_000_000_000,
					totalBytes: 5_000_000_000,
					percentage: 100,
					localModelId: "qwen3-8b-installed",
				},
			],
		});
		// Still waiting because kilo.core/models hasn't registered qwen3-8b-installed yet!
		expect(prepareResolved).toBe(false);

		const registeredInfo = {
			aiProviderId: LOCAL_AI_PROVIDER_ID,
			modelId: "qwen3-8b-installed",
			name: "Qwen3 8B (Q4_K_M)",
			variants: [],
			attachments: false,
			reasoning: false,
			free: false,
			byok: false,
		};
		await act(async () => {
			modelsProvider.setState({
				...modelsProvider.state,
				models: { [modelKey(registeredInfo)]: registeredInfo },
			});
			await host.main.flush();
		});

		const prepareResult = await preparePromise;
		expect(prepareResult).toEqual({ modelId: "qwen3-8b-installed" });
		expect(prepare).toHaveBeenCalledWith({ modelId: "qwen3-8b-installed" });

		// Transcript card persists in ses_1 as "Download completed" even while activeModel is claude-sonnet!
		await expect
			.element(
				page
					.getByTestId("transcript-created-chat")
					.getByTestId("local-model-chat-download-completed")
					.getByTestId("local-model-chat-download-text"),
				WAIT,
			)
			.toHaveTextContent("Download completed · Qwen3 8B (Q4_K_M)");

		// Toast announces readiness with "Switch model" button since activeModel is claude-sonnet!
		await expect.element(page.getByText("Qwen3 8B (Q4_K_M) is ready to use"), WAIT).toBeVisible();
		await page.getByRole("button", { name: "Switch model" }).click();
		await vi.waitFor(() =>
			expect(selectModel).toHaveBeenCalledWith({
				model: { aiProviderId: LOCAL_AI_PROVIDER_ID, modelId: "qwen3-8b-installed" },
			}),
		);
	});

	it("cancels an active download from the composer banner and rejects waiting prepare when download is cancelled", async () => {
		const hardware: LocalInferenceHardwareProfile = {
			name: "Apple M3 Max",
			kind: "unified-memory",
			accelerator: "metal",
			memoryTotalBytes: 64 * 1024 ** 3,
			systemMemoryTotalBytes: 64 * 1024 ** 3,
			memoryBandwidthGBps: 400,
		};
		const catalog: ModelCatalog = {
			total: 1,
			models: [
				{
					id: "phi4",
					name: "Phi 4",
					description: "Compact model",
					numParameters: 4_000_000_000,
					modelType: "Text Generation",
					publisher: "Microsoft",
					libraryName: "gguf",
					license: "mit",
					contextWindowSize: 16_384,
					tags: ["chat"],
					capabilities: { chat: true, embedding: false, vision: false, toolCalling: false },
					quantizations: [
						{
							id: "q4_k_m",
							method: "Q4_K_M",
							sizeBytes: 2_500_000_000,
							sha256: "d".repeat(64),
						},
					],
				},
			],
		};
		const startDownload = vi.fn(
			async (input: {
				source?: string;
				modelId: string;
				quantizationId: string;
			}): Promise<ModelDownload> => ({
				...(input.source ? { source: input.source } : {}),
				modelId: input.modelId,
				quantizationId: input.quantizationId,
				status: "downloading",
				transferredBytes: 500_000_000,
				totalBytes: 2_500_000_000,
				percentage: 20,
			}),
		);
		const cancelDownload = vi.fn(
			async (input: {
				source?: string;
				modelId: string;
				quantizationId: string;
			}): Promise<ModelDownload> => ({
				...(input.source ? { source: input.source } : {}),
				modelId: input.modelId,
				quantizationId: input.quantizationId,
				status: "cancelled",
				transferredBytes: 500_000_000,
				totalBytes: 2_500_000_000,
				percentage: 20,
			}),
		);
		const host = await bootLocalInferenceHost({
			webEntry: localInferenceWebEntry,
			handlers: {
				hardwareProfile: async () => hardware,
				listCatalog: async () => catalog,
				resolveCatalogAccess: async () => undefined,
				startDownload,
				cancelDownload,
			},
		});
		const [source] = host.renderer.extensions.list(ModelSource);
		const [banner] = host.renderer.extensions.list(ComposerBanner);
		const [transcriptItem] = host.renderer.extensions.list(TranscriptItem);
		const BannerComponent = banner!.implementation!.Component;
		const TranscriptState = transcriptItem!.implementation!.State;
		const SourceState = source!.implementation!.State;
		const chatCtx: ComposerContext = {
			workSessionId: "wses_1",
			chatId: "ses_1",
			directory: "/app",
			workspaceId: "ws_1",
			workspaceFolders: [],
		};
		let entryId = "";
		host.render(
			<>
				<SourceState>
					{(s) => {
						entryId = s.catalogModels?.[0]?.id ?? "";
						return <div data-qa-id="phi-probe">{s.catalogModels?.[0]?.name ?? ""}</div>;
					}}
				</SourceState>
				<BannerComponent {...chatCtx} />
				<TranscriptState context={chatCtx}>
					{(entries) => entries.map((e) => <div key={e.id}>{e.node}</div>)}
				</TranscriptState>
			</>,
		);
		await expect.element(page.getByTestId("phi-probe"), WAIT).toHaveTextContent("Phi 4");

		const selected = await source!.implementation!.selectCatalogQuantization!(
			entryId,
			"q4_k_m",
			chatCtx,
		);
		await host.update({
			downloads: [
				{
					source: ANACONDA_CATALOG.source,
					modelId: "phi4",
					quantizationId: "q4_k_m",
					status: "verifying",
					transferredBytes: 2_500_000_000,
					totalBytes: 2_500_000_000,
					percentage: 99,
				},
			],
		});
		await expect
			.element(page.getByTestId("local-model-download-banner"), WAIT)
			.toHaveTextContent("Verifying Phi 4 (Q4_K_M)…");

		const pendingPrepare = source!.implementation!.prepare!(selected.modelId);
		// Attach handler immediately so rejection isn't flagged unhandled before expect().rejects.
		pendingPrepare.catch(() => undefined);

		await page.getByTestId("local-model-download-banner-cancel").click();
		await vi.waitFor(() =>
			expect(cancelDownload).toHaveBeenCalledWith({
				source: ANACONDA_CATALOG.source,
				modelId: "phi4",
				quantizationId: "q4_k_m",
			}),
		);
		await host.update({
			downloads: [
				{
					source: ANACONDA_CATALOG.source,
					modelId: "phi4",
					quantizationId: "q4_k_m",
					status: "cancelled",
					transferredBytes: 500_000_000,
					totalBytes: 2_500_000_000,
					percentage: 20,
				},
			],
		});

		await expect(pendingPrepare).rejects.toThrow("cancelled");
		await expect
			.element(page.getByTestId("local-model-chat-download-cancelled"), WAIT)
			.toHaveTextContent("Download canceled · Phi 4 (Q4_K_M)");
	});
});

describe("kilo.local-inference's renderer entry without other plugins", () => {
	it("activates and shows its page without errors when kilo.core, kilo.shell and kilo.chat are absent", async () => {
		const errors: unknown[][] = [];
		const logger: KernelLogger = {
			debug: () => undefined,
			info: () => undefined,
			warn: () => undefined,
			error: (...args: unknown[]) => void errors.push(args),
		};
		const { main, renderer } = await createTestKernelPair({
			main: [
				{
					manifest,
					definitions: LOCAL_INFERENCE_DEFINITIONS,
					entry: definePlugin({ register: () => {} }),
				},
			],
			renderer: [
				{ manifest, definitions: LOCAL_INFERENCE_DEFINITIONS, entry: localInferenceWebEntry },
			],
			logger,
		});
		await main.flush();

		expect(renderer.extensions.list(StatusBarItem)).toEqual([]);
		render(
			<KernelProvider kernel={renderer} as={manifest.id}>
				<QueryClientProvider
					client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
				>
					<TooltipProvider>
						<LocalModelLoadingToast />
						<LocalModelServerSettings />
					</TooltipProvider>
				</QueryClientProvider>
			</KernelProvider>,
		);
		await expect.element(page.getByTestId("local-model-server-page"), WAIT).toBeVisible();
		await expect.element(page.getByTestId("local-model-server-error"), WAIT).toBeVisible();
		expect(errors).toEqual([]);
	});

	it("asks for the download again when its record disappears instead of waiting forever", async () => {
		const identity = {
			source: ANACONDA_CATALOG.source,
			modelId: "qwen3-8b",
			quantizationId: "q4_k_m",
		};
		const download = (patch: Partial<ModelDownload>): ModelDownload => ({
			...identity,
			status: "downloading",
			transferredBytes: 0,
			totalBytes: 5_000_000_000,
			percentage: 0,
			...patch,
		});
		const startDownload = vi.fn(async (): Promise<ModelDownload> => download({}));
		const host = await bootLocalInferenceHost({
			webEntry: localInferenceWebEntry,
			handlers: { startDownload },
			initialState: { catalogs: [ANACONDA_CATALOG] },
		});
		const [source] = host.renderer.extensions.list(ModelSource);

		const preparing = source!.implementation!.prepare!(pendingCatalogModelId(identity)).then(
			() => "resolved" as const,
			(error: Error) => error,
		);
		await vi.waitFor(() => expect(startDownload).toHaveBeenCalledTimes(1));

		// The record shows up, then settles away before Kilo registers the model.
		await host.update({ downloads: [download({ transferredBytes: 1 })] });
		await host.update({ downloads: [] });

		await vi.waitFor(() => expect(startDownload).toHaveBeenCalledTimes(2));

		// The re-started run is cancelled: the prompt fails instead of hanging.
		await host.update({ downloads: [download({ status: "cancelled", transferredBytes: 1 })] });
		await expect(preparing).resolves.toMatchObject({
			message: expect.stringMatching(/cancelled/i),
		});
	});
});
