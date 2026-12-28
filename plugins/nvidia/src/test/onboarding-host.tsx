// Test host for kilo.nvidia's window: the real kilo.shell (via `renderShell`)
// showing first-run onboarding, with kilo.nvidia's renderer entry. In main,
// kilo.nvidia only says whether the machine is supported, and
// kilo.local-inference is answered under its real manifest and definitions by
// a stand-in the test drives (their real main entries need Node).
import { act } from "@testing-library/react";
import { vi } from "vitest";

import {
	KernelError,
	type DomainObjectProvider,
	type PluginEntry,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { KiloWorkStyle } from "@kilo-desktop/plugin-core/contracts";
import localInferenceManifest from "@kilo-desktop/plugin-local-inference/plugin.json";
import {
	LOCAL_INFERENCE_DEFINITIONS,
	LocalModels,
	MODEL_CATALOG_FLAG,
	ModelServer,
	type LocalModel,
	type ModelDownload,
	type ModelDownloadIdentity,
	type RecommendedModel,
	type RecommendedModels,
} from "@kilo-desktop/plugin-local-inference/contracts";
import { renderShell } from "@kilo-desktop/plugin-shell/testing";

import manifest from "../../plugin.json";
import { NVIDIA_DEFINITIONS, NVIDIA_MODEL_CATALOG_SOURCE, NVIDIA_MODELS_FLAG } from "../contracts";
import { nvidiaWebEntry } from "../web";

const GIBIBYTE = 1024 ** 3;

function recommended(id: string, name: string): RecommendedModel {
	return {
		quantizationId: `${id}/q4`,
		fit: "runs-great",
		fitLabel: "Runs Great",
		tokensPerSecond: { min: 62, max: 93 },
		model: {
			id,
			name,
			description: `${name} text-generation model.`,
			numParameters: 27_000_000_000,
			modelType: "Text generation",
			publisher: "qwen",
			libraryName: "llama.cpp",
			license: "See the model card",
			contextWindowSize: 131_072,
			tags: ["nvidia-recipe"],
			quantizations: [
				{
					id: `${id}/q4`,
					method: "Q4_K_M",
					sizeBytes: 16 * GIBIBYTE,
					sha256: "a".repeat(64),
					files: [
						{ role: "draft", name: "draft.gguf", sizeBytes: 2 * GIBIBYTE, sha256: "b".repeat(64) },
					],
				},
			],
			capabilities: { chat: true, embedding: false, vision: false },
		},
	};
}

export const BEST_MODEL = recommended("best/coder", "Best Coder 27B");
export const SECOND_MODEL = recommended("second/coder", "Second Coder 27B");

export const BEST_IDENTITY: ModelDownloadIdentity = {
	source: NVIDIA_MODEL_CATALOG_SOURCE,
	modelId: BEST_MODEL.model.id,
	quantizationId: BEST_MODEL.quantizationId,
};

export function bestDownload(overrides: Partial<ModelDownload> = {}): ModelDownload {
	return {
		...BEST_IDENTITY,
		status: "downloading",
		transferredBytes: 0,
		totalBytes: 18 * GIBIBYTE,
		percentage: 0,
		...overrides,
	};
}

export interface NvidiaOnboardingOptions {
	/** Whether the machine has a supported NVIDIA GPU (true unless set). */
	readonly supported?: boolean;
	/** The Local Model Server's catalog flag (on unless set). */
	readonly catalog?: boolean;
	readonly recommend?: () => Promise<RecommendedModels>;
	readonly models?: readonly LocalModel[];
}

/** kilo.core with the terms accepted, and a work style to get past the step before this one. */
function fakeCore(sdk: PluginSdk): void {
	sdk.context.set("termsAccepted", true);
	sdk.domainObjects.provide(KiloWorkStyle, () => ({
		initialState: { style: null },
		methods: { conflicts: () => ({ keys: [] }), apply: () => undefined },
	}));
}

export async function renderNvidiaOnboarding(options: NvidiaOnboardingOptions = {}) {
	let nvidia: PluginSdk | undefined;
	let server: DomainObjectProvider<typeof ModelServer> | undefined;
	let models: DomainObjectProvider<typeof LocalModels> | undefined;
	const setDownloads = (downloads: ModelDownload[]) =>
		server!.update((state) => ({ ...state, downloads }));
	const recommendedModels = vi.fn(async (_input: unknown): Promise<RecommendedModels> =>
		options.recommend ? options.recommend() : { coding: [BEST_MODEL, SECOND_MODEL], small: [] },
	);
	const startDownload = vi.fn(async (_identity: ModelDownloadIdentity) => {
		setDownloads([bestDownload()]);
		return bestDownload();
	});
	const cancelDownload = vi.fn(async (_identity: ModelDownloadIdentity) => {
		setDownloads([bestDownload({ status: "cancelled" })]);
		return bestDownload({ status: "cancelled" });
	});
	const unused = () => Promise.reject(new KernelError("UNAVAILABLE", "Not in this test."));
	const methodsOf = (definition: { readonly methods: object }) =>
		Object.fromEntries(Object.keys(definition.methods).map((name) => [name, unused]));

	const localInferenceMain: PluginEntry = {
		register(sdk) {
			models = sdk.domainObjects.provide(LocalModels, () => ({
				initialState: { models: [...(options.models ?? [])] },
				methods: methodsOf(LocalModels) as never,
			}));
			server = sdk.domainObjects.provide(ModelServer, () => ({
				initialState: { status: { status: "idle" as const }, downloads: [], catalogs: [] },
				methods: {
					...methodsOf(ModelServer),
					recommendedModels: (input: unknown) => recommendedModels(input),
					startDownload: (input: ModelDownloadIdentity) => startDownload(input),
					cancelDownload: (input: ModelDownloadIdentity) => cancelDownload(input),
				} as never,
			}));
		},
	};
	const nvidiaMain: PluginEntry = {
		register(sdk) {
			nvidia = sdk;
			sdk.context.set("supported", options.supported ?? true);
		},
	};

	const { main } = await renderShell(
		[
			{
				manifest: localInferenceManifest,
				definitions: LOCAL_INFERENCE_DEFINITIONS,
				main: localInferenceMain,
			},
			{ manifest, definitions: NVIDIA_DEFINITIONS, main: nvidiaMain, web: nvidiaWebEntry },
		],
		{
			desktop: true,
			onboarding: true,
			core: fakeCore,
			flags: { [NVIDIA_MODELS_FLAG]: true, [MODEL_CATALOG_FLAG]: options.catalog ?? true },
		},
	);
	const apply = (mutate: () => void) =>
		act(async () => {
			mutate();
			await main.flush();
		});

	return {
		recommendedModels,
		startDownload,
		cancelDownload,
		/** Hardware detection finished. */
		setSupported: (supported: boolean) => apply(() => nvidia!.context.set("supported", supported)),
		setDownload: (download: ModelDownload) => apply(() => setDownloads([download])),
		setModels: (next: LocalModel[]) => apply(() => models!.setState({ models: next })),
	};
}
