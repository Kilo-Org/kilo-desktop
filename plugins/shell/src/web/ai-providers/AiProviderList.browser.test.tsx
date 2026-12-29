import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
	definePlugin,
	KernelClipboard,
	KernelError,
	KernelOs,
	type DomainObjectProvider,
	type PluginEntry,
} from "@kilo-desktop/kernel";
import { createPluginHost, type PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import {
	CORE_DEFINITIONS,
	Models,
	type AiProvider,
	type AiProviderOAuthAuthorization,
	type CustomAiProvider,
	type ModelsState,
} from "@kilo-desktop/plugin-core/contracts";

import shellManifest from "../../../plugin.json";
import { SettingsSection, SHELL_DEFINITIONS } from "../../contracts";
import { AiProviderList } from "./AiProviderList";

const KILO: AiProvider = {
	id: "kilo",
	name: "Kilo Gateway",
	connected: true,
	source: "kilo",
	env: [],
	canDisconnect: false,
};

function catalog(id: string, name: string, connected: boolean): AiProvider {
	return { id, name, connected, source: "api", env: [], canDisconnect: connected };
}

const POPULAR: Record<string, string> = {
	anthropic: "Anthropic",
	deepseek: "DeepSeek",
	openai: "OpenAI",
	google: "Google",
	openrouter: "OpenRouter",
	vercel: "Vercel",
};

/** Kilo's gateway plus every popular AI provider, `connected` ones connected with a key. */
function aiProviders(connected: string[] = [], extra: AiProvider[] = []) {
	const entries = [
		KILO,
		...Object.entries(POPULAR).map(([id, name]) => catalog(id, name, connected.includes(id))),
		...extra,
	];
	return Object.fromEntries(entries.map((entry) => [entry.id, entry]));
}

const VLLM: AiProvider = {
	id: "vllm",
	name: "Local vLLM",
	connected: true,
	source: "custom",
	env: [],
	canDisconnect: true,
};

const SAVED_VLLM: CustomAiProvider = {
	aiProviderId: "vllm",
	name: "Local vLLM",
	baseUrl: "http://127.0.0.1:8000/v1",
	apiFormat: "openai-compatible",
	models: [{ modelId: "qwen", name: "Qwen", contextWindow: 32_768 }],
};

interface FakeModelsOptions {
	readonly ready?: boolean;
	readonly aiProviders?: Record<string, AiProvider>;
	readonly saved?: Record<string, CustomAiProvider>;
}

/**
 * Stands in for kilo.core's models: AI providers the test controls and
 * mutations that change them the way kilo.core's re-read would. Each method
 * is a spy; queue a failure or a hang with `failNext` / `hangNext`.
 */
function fakeCore(options: FakeModelsOptions) {
	let models: DomainObjectProvider<typeof Models> | undefined;
	const saved: Record<string, CustomAiProvider> = { ...options.saved };
	const failures = new Map<string, Error[]>();
	const hangs = new Set<string>();
	const guard = (method: string) => {
		const failure = failures.get(method)?.shift();
		if (failure) throw failure;
		if (hangs.delete(method)) return new Promise<never>(() => undefined);
		return undefined;
	};
	const setProviders = (
		update: (current: Record<string, AiProvider>) => Record<string, AiProvider>,
	) => models!.update((state) => ({ ...state, aiProviders: update(state.aiProviders) }));

	const oauthAuthorization: { current: AiProviderOAuthAuthorization } = {
		current: {
			url: "https://chatgpt.com/oauth/authorize",
			method: "auto",
			instructions: "Complete authorization in your browser.",
		},
	};
	let completeResolver: (() => void) | undefined;
	const deferNextOAuthComplete = () => {
		let resolve!: () => void;
		const promise = new Promise<void>((res) => {
			resolve = res;
		});
		completeResolver = resolve;
		return promise;
	};
	let pendingOAuthComplete: Promise<void> | undefined;

	const methods = {
		refresh: vi.fn(async () => {
			await guard("refresh");
			models!.update((state) => ({ ...state, ready: true }));
		}),
		connectAiProvider: vi.fn(
			async ({
				aiProviderId,
			}: {
				aiProviderId: string;
				apiKey: string;
				metadata?: Record<string, string> | undefined;
			}) => {
				await guard("connectAiProvider");
				setProviders((current) => ({
					...current,
					[aiProviderId]: {
						...current[aiProviderId]!,
						connected: true,
						source: "api",
						canDisconnect: true,
					},
				}));
			},
		),
		authorizeAiProviderOAuth: vi.fn(
			async (_input: {
				aiProviderId: string;
				method: number;
				inputs?: Record<string, string> | undefined;
			}) => {
				await guard("authorizeAiProviderOAuth");
				return oauthAuthorization.current;
			},
		),
		completeAiProviderOAuth: vi.fn(
			async ({
				aiProviderId,
			}: {
				aiProviderId: string;
				method: number;
				code?: string | undefined;
			}) => {
				await guard("completeAiProviderOAuth");
				if (pendingOAuthComplete) {
					const gate = pendingOAuthComplete;
					pendingOAuthComplete = undefined;
					await gate;
				}
				setProviders((current) => ({
					...current,
					[aiProviderId]: {
						...current[aiProviderId]!,
						connected: true,
						source: "oauth",
						canDisconnect: true,
					},
				}));
			},
		),
		cancelAiProviderOAuth: vi.fn((_input: { aiProviderId: string }) => undefined),
		disconnectAiProvider: vi.fn(async ({ aiProviderId }: { aiProviderId: string }) => {
			await guard("disconnectAiProvider");
			setProviders((current) => {
				const { [aiProviderId]: removed, ...rest } = current;
				if (!removed || removed.source === "custom") return rest;
				return { ...rest, [aiProviderId]: { ...removed, connected: false, canDisconnect: false } };
			});
		}),
		saveCustomAiProvider: vi.fn(async (provider: CustomAiProvider) => {
			await guard("saveCustomAiProvider");
			saved[provider.aiProviderId] = provider;
			setProviders((current) => ({
				...current,
				[provider.aiProviderId]: { ...VLLM, id: provider.aiProviderId, name: provider.name },
			}));
		}),
		customAiProvider: vi.fn(async ({ aiProviderId }: { aiProviderId: string }) => {
			await guard("customAiProvider");
			return saved[aiProviderId] ?? null;
		}),
		presentEnv: vi.fn(async ({ names }: { names: string[] }) => ({ names })),
		detectCustomModelContext: vi.fn(
			async (_input: {
				aiProviderId?: string | undefined;
				baseUrl: string;
				apiKey?: string | undefined;
				headers?: Record<string, string> | undefined;
				modelIds: string[];
			}): Promise<{ contextWindows: Record<string, number> }> => ({ contextWindows: {} }),
		),
		listCustomModels: vi.fn(
			async (_input: {
				aiProviderId?: string | undefined;
				baseUrl: string;
				apiKey?: string | undefined;
			}): Promise<{ modelIds: string[] }> => {
				await guard("listCustomModels");
				return { modelIds: [] };
			},
		),
	};

	const openExternal = vi.fn((_url: string) => true);
	const writeText = vi.fn((_text: string) => undefined);

	const initialState: ModelsState = {
		ready: options.ready ?? true,
		followingAccount: false,
		aiProviders: options.aiProviders ?? aiProviders(),
		models: {},
		defaults: {},
		preferences: { byAgent: {}, variants: {}, recent: [], favorites: [], autoFreeModels: true },
		gatewayCatalog: { details: [], fetchedAt: null },
	};
	const main: PluginEntry = definePlugin({
		register(sdk) {
			models = sdk.domainObjects.provide(Models, () => ({
				initialState,
				methods: {
					...methods,
					refreshGatewayCatalog: () => undefined,
					remember: () => undefined,
					recordRecent: () => undefined,
					setFavorite: () => undefined,
					setAutoFreeModels: () => undefined,
				},
			}));
		},
	});
	return {
		main,
		methods,
		openExternal,
		writeText,
		setOAuthAuthorization: (next: AiProviderOAuthAuthorization) => {
			oauthAuthorization.current = next;
		},
		deferOAuthComplete: () => {
			pendingOAuthComplete = deferNextOAuthComplete();
			return () => completeResolver?.();
		},
		failNext: (method: keyof typeof methods, error: Error) =>
			failures.set(method, [...(failures.get(method) ?? []), error]),
		hangNext: (method: keyof typeof methods) => hangs.add(method),
		setProviders: (next: Record<string, AiProvider>) => setProviders(() => next),
	};
}

/** Settings → AI Providers as the settings area draws it: the list below Kilo Gateway's panel. */
function AiProvidersPage() {
	return <AiProviderList hiddenAiProviderIds={["kilo"]} />;
}

function StrictAiProvidersPage() {
	return (
		<StrictMode>
			<AiProviderList hiddenAiProviderIds={["kilo"]} />
		</StrictMode>
	);
}

let host: PluginHost | undefined;

afterEach(async () => {
	await host?.dispose();
	host = undefined;
});

async function renderList(
	options: FakeModelsOptions & {
		withoutModels?: boolean;
		strict?: boolean;
		/** Queues failures or hangs before the list first renders. */
		setup?: (core: ReturnType<typeof fakeCore>) => void;
	} = {},
) {
	const core = fakeCore(options);
	options.setup?.(core);
	host = await createPluginHost(
		[
			{
				manifest: coreManifest,
				definitions: CORE_DEFINITIONS,
				...(options.withoutModels ? {} : { main: core.main }),
			},
			{
				manifest: shellManifest,
				definitions: SHELL_DEFINITIONS,
				web: definePlugin({
					register(sdk) {
						sdk.extensions.implement(SettingsSection, "ai-providers", {
							component: options.strict ? StrictAiProvidersPage : AiProvidersPage,
						});
					},
				}),
			},
		],
		{ host: { desktop: true } },
	);
	host.main.kernelSdk.domainObjects.provide(KernelOs, () => ({
		initialState: {},
		methods: {
			openExternal: ({ url }) => core.openExternal(url),
			showItemInFolder: () => {},
			showLogs: () => ({ revealed: true }),
			logFilePath: () => "/logs/main.log",
		},
	}));
	host.main.kernelSdk.domainObjects.provide(KernelClipboard, () => ({
		initialState: {},
		methods: {
			writeText: ({ text }) => core.writeText(text),
		},
	}));
	host.renderSlot(SettingsSection, {}, { select: (section) => section.component });
	return { screen: page, ...core };
}

async function openCustomDialog(screen: typeof page) {
	await screen.getByTestId("kilo-providers-add-provider").click();
	await screen.getByTestId("kilo-providers-add-custom").click();
	await expect.element(screen.getByTestId("kilo-providers-custom-dialog")).toBeVisible();
}

describe("AiProviderList", () => {
	it("says provider management needs the desktop app without kilo.core's models", async () => {
		const { screen } = await renderList({ withoutModels: true });
		await expect
			.element(screen.getByTestId("kilo-providers-page"))
			.toHaveAttribute("data-state", "unavailable");
		await expect.element(screen.getByTestId("kilo-providers-unavailable")).toBeVisible();
	});

	it("asks kilo.core to read the AI providers, showing a placeholder until they arrive", async () => {
		const { screen, methods } = await renderList({
			ready: false,
			setup: (core) => core.hangNext("refresh"),
		});

		await vi.waitFor(() => expect(methods.refresh).toHaveBeenCalledOnce());
		await expect.element(screen.getByTestId("kilo-providers-loading-provider")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeDisabled();
	});

	it("shows a failed read with a retry, and the list once it succeeds", async () => {
		const { screen, methods } = await renderList({
			ready: false,
			aiProviders: aiProviders(["anthropic"]),
			setup: (core) => core.failNext("refresh", new KernelError("UNAVAILABLE", "catalog offline")),
		});

		await expect
			.element(screen.getByTestId("kilo-providers-error"))
			.toMatchTextContent(/catalog offline/);
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeDisabled();
		await screen.getByTestId("kilo-providers-retry").click();

		await expect.element(screen.getByTestId("kilo-providers-row-anthropic")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
		expect(methods.refresh).toHaveBeenCalledTimes(2);
	});

	it("leaves out AI providers drawn by a panel and those a plugin manages", async () => {
		const { screen } = await renderList({
			aiProviders: aiProviders(
				["openai"],
				[{ ...VLLM, id: "local-server", name: "Local Model Server", source: "plugin" }],
			),
		});
		await expect.element(screen.getByTestId("kilo-providers-row-openai")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-row-kilo")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-local-server"))
			.not.toBeInTheDocument();
	});

	it("keeps one dialog shell mounted across provider setup steps", async () => {
		const { screen } = await renderList();
		await screen.getByTestId("kilo-providers-add-provider").click();
		await expect.element(screen.getByTestId("kilo-providers-add-dialog")).toBeVisible();
		const dialog = document.querySelector('[data-slot="dialog-content"]');
		expect(dialog).not.toBeNull();
		const dialogWidth = dialog!.getBoundingClientRect().width;

		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await expect.element(screen.getByTestId("kilo-providers-connect-dialog")).toBeVisible();
		expect(document.querySelector('[data-slot="dialog-content"]')).toBe(dialog);

		await screen.getByRole("button", { name: "Back" }).click();
		await screen.getByTestId("kilo-providers-add-custom").click();
		await expect.element(screen.getByTestId("kilo-providers-custom-dialog")).toBeVisible();
		expect(document.querySelector('[data-slot="dialog-content"]')).toBe(dialog);
		expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(1);
		expect(dialog!.getBoundingClientRect().width).toBe(dialogWidth);
	});

	it("lists the popular AI providers to add, then a custom one", async () => {
		const { screen } = await renderList({ aiProviders: aiProviders(["openai"]) });
		await expect
			.element(screen.getByTestId("kilo-providers-add-provider"))
			.toHaveTextContent("Add AI Provider");
		await screen.getByTestId("kilo-providers-add-provider").click();
		const dialog = screen.getByTestId("kilo-providers-add-dialog");
		await expect.element(dialog.getByRole("heading", { name: "Add AI Provider" })).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-anthropic")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-openai")).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-kilo")).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-custom")).toBeVisible();
	});

	it("opens custom provider configuration directly when every popular provider is added", async () => {
		const { screen } = await renderList({ aiProviders: aiProviders(Object.keys(POPULAR)) });
		await screen.getByTestId("kilo-providers-add-provider").click();
		await expect
			.element(screen.getByRole("heading", { name: "Add custom AI provider" }))
			.toBeVisible();
		await expect.element(screen.getByRole("button", { name: "Back" })).not.toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
	});

	it("connects a catalog provider with an API key", async () => {
		const { screen, methods } = await renderList();
		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await expect.element(screen.getByRole("heading", { name: "Add Anthropic" })).toBeVisible();
		await screen.getByTestId("kilo-providers-connect").click();
		await expect.element(screen.getByText("API key is required")).toBeVisible();

		await screen.getByTestId("kilo-providers-api-key").fill("sk-ant");
		await screen.getByTestId("kilo-providers-connect").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "anthropic", apiKey: "sk-ant" },
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-connect-dialog"))
			.not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic").getByText("API key"))
			.toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeEnabled();
	});

	it("keeps the connect dialog open with the reason a key was refused", async () => {
		const { screen, failNext } = await renderList();
		failNext("connectAiProvider", new KernelError("BUSINESS", "That key was refused."));
		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-bad");
		await screen.getByTestId("kilo-providers-connect").click();

		const dialog = screen.getByTestId("kilo-providers-connect-dialog");
		await expect.element(dialog.getByText("That key was refused.")).toBeVisible();
		await screen.getByRole("button", { name: "Back" }).click();
		await expect.element(screen.getByTestId("kilo-providers-add-dialog")).toBeVisible();
	});

	it("replaces the API key for a connected catalog provider", async () => {
		const { screen, methods } = await renderList({ aiProviders: aiProviders(["openai"]) });

		await expect
			.element(screen.getByTestId("kilo-providers-row-openai"))
			.toHaveAttribute("data-state", "summary");
		await screen.getByTestId("kilo-providers-toggle-openai").click();
		const editor = screen.getByTestId("kilo-providers-editor-openai");
		const input = editor.getByTestId("kilo-providers-edit-api-key");
		await expect.element(input).toHaveValue("");
		await expect.element(input).toHaveAttribute("type", "password");
		await screen.getByTestId("kilo-providers-edit-api-key-visibility").click();
		await expect.element(input).toHaveAttribute("type", "text");
		await input.fill("sk-new");
		await screen.getByTestId("kilo-providers-edit-save").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "openai", apiKey: "sk-new" },
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-row-openai"))
			.toHaveAttribute("data-state", "summary");
		await expect
			.element(screen.getByTestId("kilo-providers-editor-openai"))
			.not.toBeInTheDocument();
	});

	it("keeps an API key save error inside the expanded provider editor", async () => {
		const { screen, failNext } = await renderList({ aiProviders: aiProviders(["openai"]) });
		failNext("connectAiProvider", new KernelError("BUSINESS", "credential store unavailable"));

		await screen.getByTestId("kilo-providers-row-trigger-openai").click();
		const editor = screen.getByTestId("kilo-providers-editor-openai");
		await editor.getByTestId("kilo-providers-edit-api-key").fill("sk-new");
		await editor.getByTestId("kilo-providers-edit-save").click();

		await expect.element(editor.getByText("credential store unavailable")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-openai"))
			.toHaveAttribute("data-state", "expanded");

		await editor.getByRole("button", { name: "Cancel" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-error"))
			.toHaveTextContent("credential store unavailable");
	});

	it("does not surface an earlier provider's editor error after another provider fails", async () => {
		const { screen, failNext } = await renderList({
			aiProviders: aiProviders(["openai"], [VLLM]),
			saved: { vllm: SAVED_VLLM },
		});
		failNext("connectAiProvider", new KernelError("BUSINESS", "credential store unavailable"));
		failNext("saveCustomAiProvider", new KernelError("BUSINESS", "config write failed"));

		await screen.getByTestId("kilo-providers-toggle-openai").click();
		const apiEditor = screen.getByTestId("kilo-providers-editor-openai");
		await apiEditor.getByTestId("kilo-providers-edit-api-key").fill("sk-bad");
		await apiEditor.getByTestId("kilo-providers-edit-save").click();
		await expect.element(apiEditor.getByText("credential store unavailable")).toBeVisible();

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const customEditor = screen.getByTestId("kilo-providers-editor-vllm");
		await customEditor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");
		await customEditor.getByTestId("kilo-providers-custom-save").click();

		await expect.element(customEditor.getByText("config write failed")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
	});

	it("edits a custom provider inline and collapses after saving", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: SAVED_VLLM },
		});

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await expect
			.element(editor.getByTestId("kilo-providers-custom-name"))
			.toHaveValue("Local vLLM");
		await expect
			.element(editor.getByTestId("kilo-providers-custom-url"))
			.toHaveValue("http://127.0.0.1:8000/v1");
		await expect
			.element(editor.getByTestId("kilo-providers-model-row-0"))
			.toHaveTextContent("qwen");
		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider).toHaveBeenCalledWith(
				{
					aiProviderId: "vllm",
					name: "Local vLLM",
					baseUrl: "http://127.0.0.1:9000/v1",
					apiFormat: "openai-compatible",
					// The origin changed, so the old key is explicitly cleared.
					apiKey: "",
					models: [
						{
							modelId: "qwen",
							name: "Qwen",
							reasoning: false,
							attachments: false,
							contextWindow: 32_768,
						},
					],
				},
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm"))
			.toHaveAttribute("data-state", "summary");
	});

	it("explains a custom provider it can't read back for editing", async () => {
		const { screen } = await renderList({ aiProviders: aiProviders([], [VLLM]) });

		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await expect.element(screen.getByText("Local vLLM can't be edited here.")).toBeVisible();
		await screen.getByRole("button", { name: "Close" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm"))
			.toHaveAttribute("data-state", "summary");
	});

	it("shows why a custom provider couldn't be read", async () => {
		const { screen, failNext } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: SAVED_VLLM },
		});
		failNext("customAiProvider", new KernelError("UNAVAILABLE", "Kilo isn't running."));

		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await expect.element(screen.getByText("Kilo isn't running.")).toBeVisible();
	});

	it("removes a custom provider's stored key on request", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: { ...SAVED_VLLM, apiKey: "********" } },
		});

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-custom-key-remove").click();
		await expect.element(editor.getByText("Removal pending")).toBeVisible();
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toMatchObject({ apiKey: "" }),
		);
	});

	it("discards unsaved custom provider edits on cancel", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: SAVED_VLLM },
		});

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-custom-name").fill("Renamed");
		await editor.getByRole("button", { name: "Cancel" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm"))
			.toHaveAttribute("data-state", "summary");

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		await expect
			.element(
				screen.getByTestId("kilo-providers-editor-vllm").getByTestId("kilo-providers-custom-name"),
			)
			.toHaveValue("Local vLLM");
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();
	});

	it("saves a custom provider after validation", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-save").click();
		await expect.element(screen.getByText("Enter a provider name")).toBeVisible();

		await screen.getByTestId("kilo-providers-custom-name").fill("Local vLLM");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8000/v1");
		await screen.getByTestId("kilo-providers-custom-key").fill("sk-local");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-model-context-input").fill("32768");
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider).toHaveBeenCalledWith(
				{
					aiProviderId: "local-vllm",
					name: "Local vLLM",
					baseUrl: "http://127.0.0.1:8000/v1",
					apiFormat: "openai-compatible",
					apiKey: "sk-local",
					models: [
						{
							modelId: "qwen",
							name: "qwen",
							reasoning: false,
							attachments: false,
							contextWindow: 32_768,
						},
					],
				},
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-custom-dialog"))
			.not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-row-local-vllm")).toBeVisible();
	});

	it("saves the API format, reasoning, image support and headers chosen", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Claude Proxy");
		await screen.getByTestId("kilo-providers-custom-url").fill("https://proxy.example.com/v1");
		await screen.getByTestId("kilo-providers-custom-npm").click();
		await screen.getByRole("option", { name: "Anthropic Messages" }).click();
		await screen.getByTestId("kilo-providers-model-id-input").fill("claude");
		await screen.getByTestId("kilo-providers-model-context-input").fill("32768");
		await screen.getByTestId("kilo-providers-model-reasoning-input").click();
		await screen.getByTestId("kilo-providers-add-model").click();
		await screen.getByTestId("kilo-providers-model-images-all").click();
		await screen.getByTestId("kilo-providers-custom-advanced").click();
		await screen.getByTestId("kilo-providers-header-key-input").fill("X-Team");
		await screen.getByTestId("kilo-providers-header-value-input").fill("desktop");
		await screen.getByTestId("kilo-providers-add-header").click();
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toEqual({
				aiProviderId: "claude-proxy",
				name: "Claude Proxy",
				baseUrl: "https://proxy.example.com/v1",
				apiFormat: "anthropic-messages",
				headers: { "X-Team": "desktop" },
				models: [
					{
						modelId: "claude",
						name: "claude",
						reasoning: true,
						attachments: true,
						contextWindow: 32_768,
					},
				],
			}),
		);
	});

	it("saves the context and output limits entered for each model", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Local llama");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8080/v1");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-model-context-input").fill("65536");
		await screen.getByTestId("kilo-providers-model-output-input").fill("8192");
		await screen.getByTestId("kilo-providers-add-model").click();
		await screen.getByTestId("kilo-providers-model-id-input").fill("llama");
		await screen.getByTestId("kilo-providers-add-model").click();
		await screen.getByTestId("kilo-providers-model-context-1").fill("32768");
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models).toEqual([
				{
					modelId: "qwen",
					name: "qwen",
					reasoning: false,
					attachments: false,
					contextWindow: 65_536,
					maxOutputTokens: 8_192,
				},
				{
					modelId: "llama",
					name: "llama",
					reasoning: false,
					attachments: false,
					contextWindow: 32_768,
				},
			]),
		);
	});

	it("warns about models with no context limit until one is entered", async () => {
		const { screen } = await renderList();
		await openCustomDialog(screen);
		const warning = screen.getByTestId("kilo-providers-models-without-context");
		await expect.element(warning).not.toBeInTheDocument();

		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-add-model").click();
		await expect.element(warning).toBeVisible();
		await expect.element(warning).toMatchTextContent(/qwen/);
		await expect.element(warning).toMatchTextContent(/Context size needed/);

		await screen.getByTestId("kilo-providers-model-context-0").fill("65536");
		await expect.element(warning).not.toBeInTheDocument();
	});

	it("fills in the context size the server runs a model with when it is added", async () => {
		const { screen, methods } = await renderList();
		methods.detectCustomModelContext.mockResolvedValue({ contextWindows: { qwen: 65_536 } });
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Local llama");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8080/v1");
		await screen.getByTestId("kilo-providers-custom-key").fill("sk-local");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-add-model").click();

		await expect.element(screen.getByTestId("kilo-providers-model-context-0")).toHaveValue("65536");
		await expect
			.element(screen.getByTestId("kilo-providers-model-context-detected-0"))
			.toHaveTextContent("Context from server");
		await expect
			.element(screen.getByTestId("kilo-providers-models-without-context"))
			.not.toBeInTheDocument();
		expect(methods.detectCustomModelContext.mock.calls[0]?.[0]).toEqual({
			apiFormat: "openai-compatible",
			baseUrl: "http://127.0.0.1:8080/v1",
			apiKey: "sk-local",
			modelIds: ["qwen"],
		});

		await screen.getByTestId("kilo-providers-custom-save").click();
		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models[0]).toMatchObject({
				contextWindow: 65_536,
				detectedContextWindow: 65_536,
			}),
		);
	});

	const savedWith = (...models: CustomAiProvider["models"]) => ({
		aiProviders: aiProviders([], [VLLM]),
		saved: { vllm: { ...SAVED_VLLM, models } },
	});

	it("detects one model's context from its row, leaving the others alone", async () => {
		const { screen, methods } = await renderList(
			savedWith(
				{ modelId: "qwen", name: "Qwen", contextWindow: 65_536, detectedContextWindow: 65_536 },
				{ modelId: "llama", name: "Llama", contextWindow: 10_000 },
			),
		);
		methods.detectCustomModelContext.mockResolvedValue({
			contextWindows: { qwen: 32_768, llama: 32_768 },
		});
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-model-context-0").fill("40k");
		await expect
			.element(editor.getByTestId("kilo-providers-model-context-detected-0"))
			.not.toBeInTheDocument();

		await editor.getByTestId("kilo-providers-detect-context-1").click();

		// Asking for a row replaces what was typed there.
		await expect.element(editor.getByTestId("kilo-providers-model-context-1")).toHaveValue("32768");
		await expect
			.element(editor.getByTestId("kilo-providers-model-context-detected-1"))
			.toBeInTheDocument();
		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("40960");
		// The stored key is kilo.core's to use: the form only names the provider.
		expect(methods.detectCustomModelContext).toHaveBeenCalledOnce();
		expect(methods.detectCustomModelContext.mock.calls[0]?.[0]).toMatchObject({
			aiProviderId: "vllm",
			baseUrl: "http://127.0.0.1:8000/v1",
			modelIds: ["llama"],
		});
		expect(methods.detectCustomModelContext.mock.calls[0]?.[0]).not.toHaveProperty("apiKey");
	});

	it("keeps Save blocked with visible feedback while a context is being detected", async () => {
		const { screen, methods } = await renderList(
			savedWith({ modelId: "qwen", name: "Qwen", contextWindow: 10_000 }),
		);
		let resolveDetection!: (value: { contextWindows: Record<string, number> }) => void;
		methods.detectCustomModelContext.mockImplementation(
			() =>
				new Promise<{ contextWindows: Record<string, number> }>((resolve) => {
					resolveDetection = resolve;
				}),
		);
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		const save = editor.getByTestId("kilo-providers-custom-save");
		await expect.element(save).toBeEnabled();

		await editor.getByTestId("kilo-providers-detect-context-0").click();
		// Saving can't silently no-op: the button says it's waiting and is disabled.
		await expect.element(save).toBeDisabled();
		await expect.element(save).toHaveTextContent("Detecting context…");

		resolveDetection({ contextWindows: { qwen: 32_768 } });
		await expect.element(save).toBeEnabled();
	});

	it("says on the row when the server didn't tell its context, until one is typed", async () => {
		const { screen } = await renderList(savedWith({ modelId: "qwen", name: "Qwen" }));
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-detect-context-0").click();

		const unknown = editor.getByTestId("kilo-providers-model-context-unknown-0");
		await expect.element(unknown).toBeInTheDocument();
		await editor.getByTestId("kilo-providers-model-context-0").fill("64k");
		await expect.element(unknown).not.toBeInTheDocument();
	});

	it("doesn't take an object's own members for a detected context", async () => {
		const { screen } = await renderList(savedWith({ modelId: "constructor", name: "Odd" }));
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-detect-context-0").click();

		await expect
			.element(editor.getByTestId("kilo-providers-model-context-unknown-0"))
			.toBeInTheDocument();
		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("");
	});

	type Screen = Awaited<ReturnType<typeof renderList>>["screen"];
	it.each<[string, (screen: Screen) => Promise<void>]>([
		[
			"the server's URL was changed",
			(screen) => screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1"),
		],
		[
			"the API format was changed",
			async (screen) => {
				await screen.getByTestId("kilo-providers-custom-npm").click();
				await screen.getByRole("option", { name: "Anthropic Messages" }).click();
			},
		],
		[
			"the stored key was removed",
			(screen) => screen.getByTestId("kilo-providers-custom-key-remove").click(),
		],
	])("ignores a context size that arrives after %s", async (_, edit) => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					models: [{ modelId: "qwen", name: "Qwen" }],
				},
			},
		});
		let answer!: (result: { contextWindows: Record<string, number> }) => void;
		methods.detectCustomModelContext.mockImplementationOnce(
			() => new Promise((resolve) => (answer = resolve)),
		);
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const detect = screen.getByTestId("kilo-providers-detect-context-0");
		await detect.click();
		await expect.element(detect).toHaveAttribute("aria-disabled", "true");

		await edit(screen);
		await expect.element(detect).not.toHaveAttribute("aria-disabled");
		answer({ contextWindows: { qwen: 65_536 } });
		// The new connection's server tells nothing, so any size here is the old answer's.
		await detect.click();
		await expect
			.element(screen.getByTestId("kilo-providers-model-context-unknown-0"))
			.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-model-context-0")).toHaveValue("");
	});

	it("clears detected contexts when the server address changes, keeping manual limits", async () => {
		const { screen, methods } = await renderList(
			savedWith(
				{ modelId: "qwen", name: "Qwen", contextWindow: 65_536, detectedContextWindow: 65_536 },
				{
					modelId: "llama",
					name: "Llama",
					contextWindow: 10_000,
					detectedContextWindow: 20_000,
				},
			),
		);
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		await expect
			.element(editor.getByTestId("kilo-providers-model-context-detected-0"))
			.toBeInTheDocument();

		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");

		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("");
		await expect.element(editor.getByTestId("kilo-providers-model-context-1")).toHaveValue("10000");
		await expect
			.element(editor.getByTestId("kilo-providers-model-context-detected-0"))
			.not.toBeInTheDocument();
		await editor.getByTestId("kilo-providers-custom-save").click();
		await expect
			.element(editor.getByText("Every model needs a context size before you can save"))
			.toBeVisible();
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();

		await editor.getByTestId("kilo-providers-model-context-0").fill("4096");
		await editor.getByTestId("kilo-providers-custom-save").click();
		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models).toMatchObject([
				{ modelId: "qwen", contextWindow: 4_096 },
				{ modelId: "llama", contextWindow: 10_000 },
			]),
		);
	});

	it("clears detected contexts when a saved header is removed", async () => {
		const { screen } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					headers: { "X-Team": "core" },
					models: [
						{
							modelId: "qwen",
							name: "Qwen",
							contextWindow: 65_536,
							detectedContextWindow: 65_536,
						},
					],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("65536");

		await editor.getByTestId("kilo-providers-header-remove-0").click();

		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("");
	});

	it("clears the saved key and headers when the server origin changes", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					headers: { "X-Team": "core" },
					models: [
						{
							modelId: "qwen",
							name: "Qwen",
							contextWindow: 65_536,
							detectedContextWindow: 65_536,
						},
					],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");

		await expect.element(editor.getByText(/The server's address changed/)).toBeVisible();
		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("");
		await editor.getByTestId("kilo-providers-model-context-0").fill("4096");
		await editor.getByTestId("kilo-providers-custom-save").click();
		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const saved = methods.saveCustomAiProvider.mock.calls[0]?.[0];
		expect(saved).toMatchObject({ baseUrl: "http://127.0.0.1:9000/v1", apiKey: "" });
		expect(saved).not.toHaveProperty("headers");
	});

	it("clears saved credentials even when the URL is retyped through an invalid value", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					headers: { "X-Team": "core" },
					models: [
						{
							modelId: "qwen",
							name: "Qwen",
							contextWindow: 65_536,
							detectedContextWindow: 65_536,
						},
					],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		const url = editor.getByTestId("kilo-providers-custom-url");
		// The origin goes away before the new one is reached, as when typing it out.
		await url.fill("ht");
		await url.fill("http://127.0.0.1:9000/v1");

		await expect.element(editor.getByText(/The server's address changed/)).toBeVisible();
		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("");
		await editor.getByTestId("kilo-providers-model-context-0").fill("4096");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const saved = methods.saveCustomAiProvider.mock.calls[0]?.[0];
		expect(saved).toMatchObject({ baseUrl: "http://127.0.0.1:9000/v1", apiKey: "" });
		expect(saved).not.toHaveProperty("headers");
	});

	it("restores the saved headers when the URL returns to the saved origin", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					headers: { "X-Team": "core" },
					models: [{ modelId: "qwen", name: "Qwen", contextWindow: 32_768 }],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		const url = editor.getByTestId("kilo-providers-custom-url");
		await url.fill("http://127.0.0.1:9000/v1");
		await expect.element(editor.getByText(/The server's address changed/)).toBeVisible();
		await url.fill("http://127.0.0.1:8000/v1");
		await expect.element(editor.getByText(/The server's address changed/)).not.toBeInTheDocument();

		await editor.getByTestId("kilo-providers-custom-save").click();
		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const saved = methods.saveCustomAiProvider.mock.calls[0]?.[0];
		expect(saved).toMatchObject({
			baseUrl: "http://127.0.0.1:8000/v1",
			headers: { "X-Team": "core" },
		});
		expect(saved).not.toHaveProperty("apiKey");
	});

	it("drops a pending header draft when the server origin changes", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					models: [
						{
							modelId: "qwen",
							name: "Qwen",
							contextWindow: 65_536,
							detectedContextWindow: 65_536,
						},
					],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		// Type a header for the old server but don't add it yet.
		await editor.getByTestId("kilo-providers-custom-advanced").click();
		await screen.getByTestId("kilo-providers-header-key-input").fill("X-Secret");
		await screen.getByTestId("kilo-providers-header-value-input").fill("old-token");

		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");
		await expect.element(screen.getByTestId("kilo-providers-header-key-input")).toHaveValue("");
		await editor.getByTestId("kilo-providers-model-context-0").fill("4096");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const saved = methods.saveCustomAiProvider.mock.calls[0]?.[0];
		expect(saved).toMatchObject({ baseUrl: "http://127.0.0.1:9000/v1", apiKey: "" });
		expect(saved).not.toHaveProperty("headers");
	});

	it("keeps saved-origin header edits across a round trip to another origin", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					headers: { "X-Team": "core" },
					models: [{ modelId: "qwen", name: "Qwen", contextWindow: 32_768 }],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		// Remove the saved header while still on the saved origin.
		await editor.getByTestId("kilo-providers-header-remove-0").click();

		// Leave the origin and come straight back before saving.
		const url = editor.getByTestId("kilo-providers-custom-url");
		await url.fill("http://127.0.0.1:9000/v1");
		await url.fill("http://127.0.0.1:8000/v1");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const saved = methods.saveCustomAiProvider.mock.calls[0]?.[0];
		// The removal is kept, not undone by resurrecting the saved header.
		expect(saved).toMatchObject({ baseUrl: "http://127.0.0.1:8000/v1" });
		expect(saved).not.toHaveProperty("headers");
		expect(saved).not.toHaveProperty("apiKey");
	});

	it("keeps a header re-entered with the same value after the server origin changes", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					headers: { "X-Team": "core" },
					models: [
						{
							modelId: "qwen",
							name: "Qwen",
							contextWindow: 65_536,
							detectedContextWindow: 65_536,
						},
					],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");
		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("");

		await screen.getByTestId("kilo-providers-header-key-input").fill("X-Team");
		await screen.getByTestId("kilo-providers-header-value-input").fill("core");
		await screen.getByTestId("kilo-providers-add-header").click();
		await editor.getByTestId("kilo-providers-model-context-0").fill("4096");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toMatchObject({
			baseUrl: "http://127.0.0.1:9000/v1",
			apiKey: "",
			headers: { "X-Team": "core" },
			explicitHeaders: true,
		});
	});

	it("sends an explicit key clear on an origin change even with no known stored key", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					models: [{ modelId: "qwen", name: "Qwen", contextWindow: 65_536 }],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		// Preserve would be rejected on a new origin (a stored key may exist unlisted), so clear.
		expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toMatchObject({ apiKey: "" });
	});

	it("keeps the saved key and headers for a path change on the same origin", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: {
				vllm: {
					...SAVED_VLLM,
					apiKey: "********",
					headers: { "X-Team": "core" },
					models: [{ modelId: "qwen", name: "Qwen", contextWindow: 32_768 }],
				},
			},
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8000/api/v1");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const saved = methods.saveCustomAiProvider.mock.calls[0]?.[0];
		expect(saved).toMatchObject({ headers: { "X-Team": "core" } });
		expect(saved).not.toHaveProperty("apiKey");
	});

	it("adds the models picked from the server's list, each with its own context", async () => {
		const file = "/models/gemma-3-4b.gguf";
		const { screen, methods } = await renderList(
			savedWith({ modelId: "qwen", name: "Qwen", contextWindow: 10_000 }),
		);
		methods.listCustomModels.mockResolvedValue({ modelIds: ["qwen", file, "org/llama", "phi"] });
		methods.detectCustomModelContext.mockResolvedValue({
			contextWindows: { [file]: 131_072, "org/llama": 32_768 },
		});
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-load-models").click();

		await expect
			.element(screen.getByTestId("kilo-providers-server-model-qwen"))
			.toHaveAttribute("aria-disabled", "true");
		await screen.getByTestId("kilo-providers-server-models-search").fill("LLAMA");
		await expect
			.element(screen.getByTestId("kilo-providers-server-model-phi"))
			.not.toBeInTheDocument();
		await screen.getByTestId("kilo-providers-server-model-org/llama").click();
		await screen.getByTestId("kilo-providers-server-models-search").fill("");
		await screen.getByTestId(`kilo-providers-server-model-${file}`).click();
		await screen.getByTestId("kilo-providers-server-models-add").click();

		await expect
			.element(editor.getByTestId("kilo-providers-model-context-1"))
			.toHaveValue("131072");
		await expect.element(editor.getByTestId("kilo-providers-model-context-2")).toHaveValue("32768");
		await expect
			.element(editor.getByTestId("kilo-providers-model-row-1"))
			.toMatchTextContent(/^gemma-3-4b/);
		await expect.element(editor.getByTestId("kilo-providers-model-row-3")).not.toBeInTheDocument();
		await editor.getByTestId("kilo-providers-custom-save").click();
		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models).toMatchObject([
				{ modelId: "qwen", contextWindow: 10_000 },
				{ modelId: file, name: "gemma-3-4b", detectedContextWindow: 131_072 },
				{ modelId: "org/llama", name: "org/llama", detectedContextWindow: 32_768 },
			]),
		);
	});

	it("says why the server's models couldn't be loaded, and tries again", async () => {
		const { screen, methods, failNext } = await renderList();
		failNext(
			"listCustomModels",
			new KernelError("UNAVAILABLE", "Can't reach http://127.0.0.1/v1."),
		);
		await openCustomDialog(screen);
		const load = screen.getByTestId("kilo-providers-load-models");
		await expect.element(load).toBeDisabled();
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1/v1");
		await load.click();
		await expect
			.element(screen.getByTestId("kilo-providers-server-models-error"))
			.toHaveTextContent("Can't reach http://127.0.0.1/v1.");

		expect(methods.listCustomModels).toHaveBeenCalledTimes(1);

		methods.listCustomModels.mockResolvedValue({ modelIds: ["a", "b"] });
		await screen.getByTestId("kilo-providers-server-models-retry").click();
		await screen.getByTestId("kilo-providers-server-models-all").click();
		await screen.getByTestId("kilo-providers-server-models-add").click();
		await expect.element(screen.getByTestId("kilo-providers-model-row-1")).toBeInTheDocument();

		// Once per opening or retry, however often the picker renders.
		expect(methods.listCustomModels).toHaveBeenCalledTimes(2);
		await load.click();
		await expect
			.element(screen.getByTestId("kilo-providers-server-model-a"))
			.toHaveAttribute("aria-disabled", "true");
		await screen.getByTestId("kilo-providers-server-models-search").fill("b");
		await expect
			.element(screen.getByTestId("kilo-providers-server-model-a"))
			.not.toBeInTheDocument();
		expect(methods.listCustomModels).toHaveBeenCalledTimes(3);
	});

	it("saves a model with only a context, leaving its max output to Kilo", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Local llama");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8080/v1");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-model-context-input").fill("64K");
		await screen.getByTestId("kilo-providers-add-model").click();
		await expect.element(screen.getByTestId("kilo-providers-model-context-0")).toHaveValue("65536");
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const model = methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models[0];
		expect(model).toMatchObject({ modelId: "qwen", contextWindow: 65_536 });
		expect(model).not.toHaveProperty("maxOutputTokens");
	});

	it("doesn't save until every model has a context", async () => {
		const { screen, methods } = await renderList(
			savedWith(
				{ modelId: "qwen", name: "Qwen", contextWindow: 65_536 },
				{ modelId: "llama", name: "Llama", contextWindow: 8_192 },
			),
		);
		methods.detectCustomModelContext.mockResolvedValue({ contextWindows: { llama: 16_384 } });
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		const context = editor.getByTestId("kilo-providers-model-context-1");
		const save = editor.getByTestId("kilo-providers-custom-save");
		const error = editor.getByText("Every model needs a context size before you can save");

		await context.fill("");
		await expect.element(context).not.toHaveAttribute("aria-invalid");
		await save.click();
		await expect.element(error).toBeVisible();
		await expect.element(context).toHaveAttribute("aria-invalid", "true");
		await expect
			.element(editor.getByTestId("kilo-providers-model-context-0"))
			.not.toHaveAttribute("aria-invalid");
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();

		await editor.getByTestId("kilo-providers-detect-context-1").click();
		await expect.element(context).toHaveValue("16384");
		await expect.element(error).not.toBeInTheDocument();
		await save.click();
		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
	});

	it("doesn't judge the add row's limits until it has a model ID", async () => {
		const { screen, methods } = await renderList(
			savedWith({ modelId: "qwen", name: "Qwen", contextWindow: 65_536 }),
		);
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		const context = editor.getByTestId("kilo-providers-model-context-input");
		const id = editor.getByTestId("kilo-providers-model-id-input");
		const error = editor.getByText(/must be a whole number/);

		await context.fill("1.5");
		await id.fill("llama");
		await expect.element(error).toBeVisible();
		await expect.element(context).toHaveAttribute("aria-invalid", "true");

		await id.fill("");
		await expect.element(error).not.toBeInTheDocument();
		await expect.element(context).not.toHaveAttribute("aria-invalid");
		await editor.getByTestId("kilo-providers-custom-save").click();
		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models).toMatchObject([
				{ modelId: "qwen", contextWindow: 65_536 },
			]),
		);
	});

	it("keeps a limit as typed and says what's wrong once its field is left", async () => {
		const { screen, methods } = await renderList(savedWith({ modelId: "qwen", name: "Qwen" }));
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		const context = editor.getByTestId("kilo-providers-model-context-0");
		const error = editor.getByText(
			'Context for "qwen" must be a whole number from 256 to 100,000,000',
		);

		await context.fill("1.5");
		await expect.element(context).not.toHaveAttribute("aria-invalid");
		await editor.getByTestId("kilo-providers-model-output-0").click();
		await expect.element(context).toHaveValue("1.5");
		await expect.element(context).toHaveAttribute("aria-invalid", "true");
		await expect.element(error).toBeVisible();

		// Enter saves the form from the field itself.
		await context.fill("100000k");
		await userEvent.keyboard("{Enter}");
		await expect.element(error).toBeVisible();
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();

		await context.fill("64k");
		await expect.element(error).not.toBeInTheDocument();
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models[0]).toMatchObject({
				contextWindow: 65_536,
			}),
		);
	});

	it("rejects adding a model whose max output doesn't fit in its context", async () => {
		const { screen } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-model-context-input").fill("65536");
		await screen.getByTestId("kilo-providers-model-output-input").fill("32769");
		await screen.getByTestId("kilo-providers-add-model").click();

		await expect
			.element(
				screen.getByText(
					'Max output for "qwen" must leave room for the conversation (at most half its context)',
				),
			)
			.toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-model-row-0")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-model-output-input"))
			.toHaveAttribute("aria-invalid", "true");
		await expect
			.element(screen.getByTestId("kilo-providers-model-id-input"))
			.not.toHaveAttribute("aria-invalid");
	});

	it("shows a listed model's oversized max output beside the models when saving", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Local llama");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8080/v1");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-add-model").click();
		await screen.getByTestId("kilo-providers-model-context-0").fill("4096");
		await screen.getByTestId("kilo-providers-model-output-0").fill("8192");
		await screen.getByTestId("kilo-providers-custom-save").click();

		await expect
			.element(screen.getByTestId("kilo-providers-model-output-0"))
			.toHaveAttribute("aria-invalid", "true");
		await expect
			.element(screen.getByTestId("kilo-providers-model-id-input"))
			.not.toHaveAttribute("aria-invalid");
		await expect
			.element(
				screen.getByText(
					'Max output for "qwen" must leave room for the conversation (at most half its context)',
				),
			)
			.toBeVisible();
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();
	});

	it("generates a unique provider id when the provider name is already in use", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Anthropic");
		await screen.getByTestId("kilo-providers-custom-url").fill("https://example.com/v1");
		await screen.getByTestId("kilo-providers-model-id-input").fill("model");
		await screen.getByTestId("kilo-providers-model-context-input").fill("32768");
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toMatchObject({
				aiProviderId: "anthropic-2",
			}),
		);
	});

	it("rejects a half-filled custom header row", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Local vLLM");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8000/v1");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-model-context-input").fill("32768");
		await screen.getByTestId("kilo-providers-custom-advanced").click();
		await screen.getByTestId("kilo-providers-header-key-input").fill("Authorization");
		await screen.getByTestId("kilo-providers-custom-save").click();
		await expect.element(screen.getByText("Header name and value are both required")).toBeVisible();
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();
	});

	it("rejects a duplicated model id from the add row", async () => {
		const { screen } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-model-id-input").fill("duplicate");
		await screen.getByTestId("kilo-providers-add-model").click();
		await expect.element(screen.getByTestId("kilo-providers-model-row-0")).toBeVisible();
		await screen.getByTestId("kilo-providers-model-id-input").fill("duplicate");
		await screen.getByTestId("kilo-providers-add-model").click();
		await expect
			.element(screen.getByTestId("kilo-providers-model-id-input"))
			.toHaveAttribute("aria-invalid", "true");
		await expect.element(screen.getByText('Model ID "duplicate" is already added')).toBeVisible();
	});

	it("virtualizes large model lists while keeping table semantics, typed text and validation across scrolls", async () => {
		const many = Array.from({ length: 100 }, (_, index) => ({
			modelId: `model-${index}`,
			name: `Model ${index}`,
			contextWindow: 32_768,
		}));
		const { screen, methods } = await renderList(savedWith(...many));
		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");

		const table = editor.getByRole("table", { name: "Models" });
		await expect.element(table).toBeVisible();
		await expect.element(editor.getByTestId("kilo-providers-model-row-0")).toBeVisible();

		const renderedRows = table
			.element()
			.querySelectorAll('[data-qa-id^="kilo-providers-model-row-"]');
		expect(renderedRows.length).toBeGreaterThan(0);
		expect(renderedRows.length).toBeLessThan(many.length);

		// Type invalid text in row 0 without blurring, then scroll row 0 out of view.
		await editor.getByTestId("kilo-providers-model-context-0").fill("1.5");
		const scroller = editor.getByTestId("kilo-providers-models-scroll").element();
		scroller.scrollTop = scroller.scrollHeight;
		scroller.dispatchEvent(new Event("scroll"));

		await expect.element(editor.getByTestId("kilo-providers-model-row-99")).toBeVisible();
		await expect.element(editor.getByTestId("kilo-providers-model-row-0")).not.toBeInTheDocument();
		await expect
			.element(
				editor.getByText('Context for "model-0" must be a whole number from 256 to 100,000,000'),
			)
			.toBeVisible();
		await editor.getByTestId("kilo-providers-custom-save").click();
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();

		// Scroll back to top: typed invalid text and aria-invalid are preserved.
		scroller.scrollTop = 0;
		scroller.dispatchEvent(new Event("scroll"));
		await expect.element(editor.getByTestId("kilo-providers-model-context-0")).toHaveValue("1.5");
		await expect
			.element(editor.getByTestId("kilo-providers-model-context-0"))
			.toHaveAttribute("aria-invalid", "true");

		// Fix row 0 without blurring, scroll it out of view again, and save.
		await editor.getByTestId("kilo-providers-model-context-0").fill("64k");
		scroller.scrollTop = scroller.scrollHeight;
		scroller.dispatchEvent(new Event("scroll"));
		await expect.element(editor.getByTestId("kilo-providers-model-row-0")).not.toBeInTheDocument();

		await editor.getByTestId("kilo-providers-custom-save").click();
		await vi.waitFor(() => expect(methods.saveCustomAiProvider).toHaveBeenCalledOnce());
		const savedModels = methods.saveCustomAiProvider.mock.calls[0]?.[0]?.models;
		expect(savedModels).toHaveLength(100);
		expect(savedModels?.[0]).toMatchObject({ modelId: "model-0", contextWindow: 65_536 });
	});

	it("confirms before removing a custom provider definition", async () => {
		const { screen, methods } = await renderList({ aiProviders: aiProviders([], [VLLM]) });
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm").getByText("Custom"))
			.toBeVisible();
		await screen.getByTestId("kilo-providers-delete-vllm").click();
		await expect.element(screen.getByTestId("kilo-providers-remove-dialog")).toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-remove-confirm"))
			.toHaveTextContent("Delete AI provider");
		expect(methods.disconnectAiProvider).not.toHaveBeenCalled();

		await screen.getByTestId("kilo-providers-remove-confirm").click();
		await vi.waitFor(() =>
			expect(methods.disconnectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "vllm" },
				expect.anything(),
			),
		);
		await expect.element(screen.getByTestId("kilo-providers-row-vllm")).not.toBeInTheDocument();
	});

	it("includes environment-sourced credentials in the list, with their variables on request", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders(
				["anthropic"],
				[
					{
						id: "amazon-bedrock",
						name: "Amazon Bedrock",
						connected: true,
						source: "env",
						env: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
						canDisconnect: false,
					},
				],
			),
		});
		const row = screen.getByTestId("kilo-providers-row-amazon-bedrock");
		await expect.element(row.getByText("Environment Variables")).toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic").getByText("API key"))
			.toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-delete-amazon-bedrock"))
			.not.toBeInTheDocument();
		await expect.element(row).toHaveAttribute("data-state", "summary");
		expect(methods.presentEnv).not.toHaveBeenCalled();

		await screen.getByTestId("kilo-providers-toggle-amazon-bedrock").click();
		await expect.element(row).toHaveAttribute("data-state", "expanded");
		await expect.element(screen.getByText("AWS_ACCESS_KEY_ID")).toBeVisible();
		await expect.element(screen.getByText("AWS_REGION")).toBeVisible();
		await screen.getByTestId("kilo-providers-row-trigger-amazon-bedrock").click();
		await expect.element(row).toHaveAttribute("data-state", "summary");
	});

	it("does not treat autoloaded credentials as a stored API key", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders(
				[],
				[
					{
						id: "amazon-bedrock",
						name: "Amazon Bedrock",
						connected: true,
						source: "config",
						env: ["AWS_ACCESS_KEY_ID", "AWS_PROFILE"],
						canDisconnect: false,
					},
				],
			),
		});
		methods.presentEnv.mockResolvedValue({ names: ["AWS_PROFILE"] });
		await expect
			.element(
				screen.getByTestId("kilo-providers-row-amazon-bedrock").getByText("System credentials"),
			)
			.toBeVisible();
		await screen.getByTestId("kilo-providers-toggle-amazon-bedrock").click();
		await expect
			.element(
				screen.getByText(
					"Amazon Bedrock is connected using credentials already available on this machine, not a stored API key.",
				),
			)
			.toBeVisible();
		await expect.element(screen.getByText("AWS_PROFILE")).toBeVisible();
		await expect.element(screen.getByText("AWS_ACCESS_KEY_ID")).not.toBeInTheDocument();
	});

	it("disables provider actions while a change is pending", async () => {
		const { screen, hangNext } = await renderList({
			aiProviders: aiProviders(["openai", "anthropic"]),
		});
		hangNext("disconnectAiProvider");
		await screen.getByRole("button", { name: "Delete OpenAI" }).click();
		await expect.element(screen.getByTestId("kilo-providers-delete-anthropic")).toBeDisabled();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeDisabled();
	});

	it("clears an earlier error when a later provider action succeeds", async () => {
		const { screen, failNext, methods } = await renderList({
			aiProviders: aiProviders(["openai", "anthropic"]),
		});
		failNext("disconnectAiProvider", new KernelError("BUSINESS", "credential store unavailable"));
		await screen.getByTestId("kilo-providers-delete-openai").click();
		await expect
			.element(screen.getByTestId("kilo-providers-error"))
			.toHaveTextContent("credential store unavailable");

		await screen.getByTestId("kilo-providers-delete-anthropic").click();
		await vi.waitFor(() => expect(methods.disconnectAiProvider).toHaveBeenCalledTimes(2));
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic"))
			.not.toBeInTheDocument();
	});

	it("follows AI providers kilo.core reads later", async () => {
		const { screen, setProviders } = await renderList();
		await expect.element(screen.getByTestId("kilo-providers-inventory")).not.toBeInTheDocument();

		setProviders(aiProviders(["deepseek"]));

		await expect.element(screen.getByTestId("kilo-providers-row-deepseek")).toBeVisible();
	});

	it("shows recommended providers above a searchable list of all other catalog providers", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders(
				[],
				[
					{
						...catalog("groq", "Groq", false),
						description: "Ultra-fast inference",
					},
					{
						...catalog("mistral", "Mistral AI", false),
						description: "European frontier models",
					},
				],
			),
		});

		await screen.getByTestId("kilo-providers-add-provider").click();
		await expect.element(screen.getByTestId("kilo-providers-add-recommended")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-all")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-groq")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-mistral")).toBeVisible();

		await screen.getByTestId("kilo-providers-add-search").fill("mistral");
		await expect
			.element(screen.getByTestId("kilo-providers-add-recommended"))
			.not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-mistral")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-groq")).not.toBeInTheDocument();

		await screen.getByTestId("kilo-providers-add-mistral").click();
		await expect.element(screen.getByRole("heading", { name: "Add Mistral AI" })).toBeVisible();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-mistral");
		await screen.getByTestId("kilo-providers-connect").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "mistral", apiKey: "sk-mistral" },
				expect.anything(),
			),
		);
		await expect.element(screen.getByTestId("kilo-providers-row-mistral")).toBeVisible();
	});

	it("re-enables Add AI Provider after adding and removing a provider under StrictMode", async () => {
		const { screen } = await renderList({ strict: true });

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-ant");
		await screen.getByTestId("kilo-providers-connect").click();

		await expect.element(screen.getByTestId("kilo-providers-row-anthropic")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeEnabled();

		await screen.getByTestId("kilo-providers-delete-anthropic").click();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic"))
			.not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeEnabled();
	});

	it("lets the user pick between OAuth methods and API key when a provider offers custom auth options", async () => {
		const openaiWithAuth: AiProvider = {
			...catalog("openai", "OpenAI", false),
			authMethods: [
				{ type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
				{ type: "oauth", label: "ChatGPT Pro/Plus (headless)" },
				{ type: "api", label: "Manually enter API Key" },
			],
		};
		const { screen, methods, openExternal, writeText, setOAuthAuthorization, deferOAuthComplete } =
			await renderList({
				strict: true,
				aiProviders: {
					...aiProviders(),
					openai: openaiWithAuth,
				},
			});

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-openai").click();

		await expect.element(screen.getByTestId("kilo-providers-auth-methods")).toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-auth-method-0"))
			.toHaveTextContent("ChatGPT Pro/Plus (browser)");
		await expect
			.element(screen.getByTestId("kilo-providers-auth-method-1"))
			.toHaveTextContent("ChatGPT Pro/Plus (headless)");
		await expect
			.element(screen.getByTestId("kilo-providers-auth-method-2"))
			.toHaveTextContent("Manually enter API Key");

		// Headless OAuth displays confirmation code and allows copying before completion
		setOAuthAuthorization({
			url: "https://auth.openai.com/codex/device",
			method: "auto",
			instructions: "Enter code: ABCD-1234",
		});
		const finishOAuth = deferOAuthComplete();
		await screen.getByTestId("kilo-providers-auth-method-1").click();

		await expect
			.element(screen.getByTestId("kilo-providers-oauth-device-code"))
			.toHaveTextContent("ABCD-1234");
		await vi.waitFor(() =>
			expect(openExternal).toHaveBeenCalledWith("https://auth.openai.com/codex/device"),
		);

		await screen.getByTestId("kilo-providers-oauth-copy-code").click();
		await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("ABCD-1234"));

		finishOAuth();
		await vi.waitFor(() =>
			expect(methods.completeAiProviderOAuth).toHaveBeenCalledWith(
				{ aiProviderId: "openai", method: 1 },
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-connect-dialog"))
			.not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-openai").getByText("ChatGPT"))
			.toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-delete-openai")).toBeVisible();
	});

	it("collects prompt metadata when connecting a provider with API key prompts", async () => {
		const azureProvider: AiProvider = {
			...catalog("azure", "Azure", false),
			authMethods: [
				{
					type: "api",
					label: "API key",
					prompts: [
						{
							type: "select",
							key: "endpointType",
							message: "Endpoint type",
							options: [
								{ label: "Resource name", value: "resourceName" },
								{ label: "Base URL", value: "baseURL" },
							],
						},
						{
							type: "text",
							key: "resourceName",
							message: "Resource name",
							when: { key: "endpointType", op: "eq", value: "resourceName" },
						},
						{
							type: "text",
							key: "baseURL",
							message: "Endpoint URL",
							when: { key: "endpointType", op: "eq", value: "baseURL" },
						},
					],
				},
			],
		};
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [azureProvider]),
		});

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-azure").click();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-azure");
		await screen.getByTestId("kilo-providers-prompt-resourceName").fill("my-models");
		await screen.getByTestId("kilo-providers-connect").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{
					aiProviderId: "azure",
					apiKey: "sk-azure",
					metadata: { endpointType: "resourceName", resourceName: "my-models" },
				},
				expect.anything(),
			),
		);
		// Metadata-bearing API providers do not expose the bare key-only inline editor.
		await expect.element(screen.getByTestId("kilo-providers-row-azure")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-toggle-azure")).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-delete-azure")).toBeVisible();
	});

	it("clears stale API connect errors when returning to the login method selector", async () => {
		const bedrockProvider: AiProvider = {
			...catalog("amazon-bedrock", "Amazon Bedrock", false),
		};
		const { screen, failNext } = await renderList({
			aiProviders: aiProviders([], [bedrockProvider]),
		});
		failNext("connectAiProvider", new KernelError("BUSINESS", "Invalid Bedrock API key."));

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-amazon-bedrock").click();
		await screen.getByTestId("kilo-providers-auth-method-1").click();
		await screen.getByTestId("kilo-providers-api-key").fill("bad-key");
		await screen.getByTestId("kilo-providers-connect").click();

		const dialog = screen.getByTestId("kilo-providers-connect-dialog");
		await expect.element(dialog.getByText("Invalid Bedrock API key.")).toBeVisible();
		await screen.getByRole("button", { name: "Back" }).click();
		await expect.element(screen.getByTestId("kilo-providers-auth-methods")).toBeVisible();
		await screen.getByTestId("kilo-providers-auth-method-0").click();
		await expect.element(dialog.getByText("Invalid Bedrock API key.")).not.toBeInTheDocument();
	});

	it("ignores late OAuth authorization resolution after the dialog closes", async () => {
		let resolveAuthorize!: (auth: AiProviderOAuthAuthorization) => void;
		const openaiWithAuth: AiProvider = {
			...catalog("openai", "OpenAI", false),
			authMethods: [
				{ type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
				{ type: "api", label: "Manually enter API Key" },
			],
		};
		const { screen, methods, openExternal } = await renderList({
			aiProviders: {
				...aiProviders(),
				openai: openaiWithAuth,
			},
		});
		methods.authorizeAiProviderOAuth.mockImplementationOnce(
			() =>
				new Promise<AiProviderOAuthAuthorization>((resolve) => {
					resolveAuthorize = resolve;
				}),
		);

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-openai").click();
		await screen.getByTestId("kilo-providers-auth-method-0").click();
		await expect.element(screen.getByTestId("kilo-providers-oauth-authorizing")).toBeVisible();

		await screen.getByRole("button", { name: "Close" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-connect-dialog"))
			.not.toBeInTheDocument();

		resolveAuthorize({
			url: "https://chatgpt.com/oauth/authorize",
			method: "auto",
			instructions: "Complete authorization in your browser.",
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(openExternal).not.toHaveBeenCalled();
		expect(methods.completeAiProviderOAuth).not.toHaveBeenCalled();
	});

	it("virtualizes the all-providers catalog list when many providers are available", async () => {
		const many = Array.from({ length: 80 }, (_, index) =>
			catalog(`extra-${String(index).padStart(3, "0")}`, `Extra Provider ${index}`, false),
		);
		const { screen } = await renderList({
			aiProviders: aiProviders([], many),
		});

		await screen.getByTestId("kilo-providers-add-provider").click();
		const list = screen.getByTestId("kilo-providers-add-all");
		await expect.element(list).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-extra-000")).toBeVisible();

		const renderedButtons = list.element().querySelectorAll("button").length;
		expect(renderedButtons).toBeGreaterThan(0);
		expect(renderedButtons).toBeLessThan(many.length);

		await screen.getByTestId("kilo-providers-add-search").fill("Extra Provider 79");
		await expect.element(screen.getByTestId("kilo-providers-add-extra-079")).toBeVisible();
	});

	it("keeps the Add AI Provider modal size constant while searching", async () => {
		const many = Array.from({ length: 30 }, (_, index) =>
			catalog(`extra-${String(index).padStart(3, "0")}`, `Extra Provider ${index}`, false),
		);
		const { screen } = await renderList({
			aiProviders: aiProviders([], many),
		});

		await screen.getByTestId("kilo-providers-add-provider").click();
		const dialogLocator = screen.getByTestId("kilo-providers-add-dialog");
		await expect.element(dialogLocator).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-recommended")).toBeVisible();

		const initialRect = dialogLocator.element().getBoundingClientRect();

		const expectDialogHeightUnchanged = () => {
			expect(dialogLocator.element().getBoundingClientRect().height).toBeCloseTo(
				initialRect.height,
				1,
			);
		};

		const searchInput = screen.getByTestId("kilo-providers-add-search");
		await searchInput.fill("Extra");
		await expect
			.element(screen.getByTestId("kilo-providers-add-recommended"))
			.not.toBeInTheDocument();
		expectDialogHeightUnchanged();

		await searchInput.fill("Extra Provider 7");
		await expect.element(screen.getByTestId("kilo-providers-add-extra-007")).toBeVisible();
		expectDialogHeightUnchanged();

		await searchInput.fill("no-such-provider-xyz");
		await expect.element(screen.getByTestId("kilo-providers-add-empty")).toBeVisible();
		expectDialogHeightUnchanged();

		await screen.getByRole("button", { name: "Clear search" }).click();
		await expect.element(screen.getByTestId("kilo-providers-add-recommended")).toBeVisible();
		expectDialogHeightUnchanged();

		await searchInput.fill("Extra");
		await expect
			.element(screen.getByTestId("kilo-providers-add-recommended"))
			.not.toBeInTheDocument();
		expectDialogHeightUnchanged();
	});
});
