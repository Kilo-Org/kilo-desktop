import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { KernelDaemons, type PluginRegistration } from "@kilo-desktop/kernel";

import {
	LOCAL_AI_PROVIDER_ID,
	LOCAL_MODEL_SERVER_SETTINGS_SECTION,
	OPEN_SETTINGS_TOOL,
	ROUTER_DAEMON_KEY,
	type LocalModel,
	type ModelCatalogAccess,
} from "../contracts";
import { DEFAULT_LOCAL_CONTEXT_LENGTH } from "../shared/settings/context-limits";
import { catalogModel, catalogStandIn } from "./test-catalog";
import {
	bootLocalInferenceMain as boot,
	gguf,
	launchRecipeStandIn,
	recordingLogger,
	runtimeStandIn,
	stopLocalInferenceMains,
	temporaryDirectory,
	WAIT,
} from "./test-boot";

afterEach(stopLocalInferenceMains);

/** The kernel reports kilo.local-inference's manifest contributions to absent plugins; the entry says nothing. */
const ownMessages = (messages: unknown[][]) =>
	messages.filter(
		([message]) => !String(message).startsWith("[kilo.local-inference] Contribution"),
	);

/** The `limit` Kilo's provider entry gives a model. */
const publishedLimitOf = (host: Awaited<ReturnType<typeof boot>>, modelId: string) =>
	(
		host.provider()?.implementation?.read()?.entry as
			| { models: Record<string, { limit?: unknown }> }
			| undefined
	)?.models[modelId]?.limit;

describe("kilo.local-inference in main", () => {
	it("publishes registered models as Kilo's provider before the router runs", async () => {
		const storageDir = await temporaryDirectory();
		const modelsDir = await temporaryDirectory();
		const file = await gguf(modelsDir, "tiny.gguf");
		const host = await boot({ storageDir, windowShown: false });

		await host.models.methods.addModel({ path: file });

		await vi.waitFor(() => {
			const config = host.provider()!.implementation!.read()!;
			const entry = config.entry as {
				options: { baseURL: string };
				models: Record<string, unknown>;
			};
			expect(entry.options.baseURL).toBe("http://127.0.0.1:42000/v1");
			expect(Object.keys(entry.models)).toHaveLength(1);
			expect(config.env).toEqual({ ANACONDA_LOCAL_LLAMA_API_KEY: "router-secret" });
		}, WAIT);
		expect(host.provider()!.metadata.aiProviderId).toBe(LOCAL_AI_PROVIDER_ID);
		expect(host.router.ensureRunning).not.toHaveBeenCalledWith(
			expect.arrayContaining([expect.anything()]),
			expect.anything(),
		);
		expect(host.models.getState().models.map((model) => model.name)).toEqual(["tiny"]);
	});

	it("starts the router through its kernel daemon and loads a model on prepare", async () => {
		const modelsDir = await temporaryDirectory();
		const host = await boot();
		const model = await host.models.methods.addModel({ path: await gguf(modelsDir, "a.gguf") });

		await host.server.methods.prepare({ modelId: model.id });

		expect(host.router.prepareModel).toHaveBeenCalledWith(model.id, expect.any(Array));
		await vi.waitFor(
			() =>
				expect(host.server.getState().status).toMatchObject({
					status: "ready",
					loadedModelId: model.id,
				}),
			WAIT,
		);
		const daemons = host.main.kernelSdk.domainObjects.get(KernelDaemons)!;
		expect(daemons.getState().daemons[ROUTER_DAEMON_KEY]?.status).toBe("ready");
	});

	it("reports a model that cannot be prepared", async () => {
		const host = await boot();
		host.router.prepareModel.mockRejectedValueOnce(new Error("boom"));
		const model = await host.models.methods.addModel({
			path: await gguf(await temporaryDirectory(), "b.gguf"),
		});

		await expect(host.server.methods.prepare({ modelId: model.id })).rejects.toMatchObject({
			code: "BUSINESS",
			message: "The local model could not be prepared.",
		});
	});

	it("stops the router and the proxy when its daemon restarts, then serves again", async () => {
		const host = await boot();
		const model = await host.models.methods.addModel({
			path: await gguf(await temporaryDirectory(), "c.gguf"),
		});
		await host.server.methods.prepare({ modelId: model.id });
		const daemons = host.main.kernelSdk.domainObjects.get(KernelDaemons)!;

		host.router.ensureRunning.mockClear();

		await daemons.methods.restart({ key: ROUTER_DAEMON_KEY });

		expect(host.proxy.close).toHaveBeenCalled();
		expect(host.router.ensureRunning).toHaveBeenCalledWith([]);
		await vi.waitFor(
			() =>
				expect(host.router.ensureRunning).toHaveBeenLastCalledWith(
					[expect.objectContaining({ id: model.id })],
					expect.anything(),
				),
			WAIT,
		);
	});

	it("turns removal, update and server settings into the domain objects' answers", async () => {
		const host = await boot();
		const model = await host.models.methods.addModel({
			path: await gguf(await temporaryDirectory(), "d.gguf"),
		});

		await expect(
			host.models.methods.updateModel({ id: "missing", settings: { temperature: 0.2 } }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			host.models.methods.updateModel({ id: model.id, settings: { temperature: 0.2 } }),
		).resolves.toMatchObject({ settings: { temperature: 0.2 } });
		await expect(
			host.models.methods.removeModel({ id: "missing", mode: "registry-only" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(host.server.methods.updateSettings({ port: 8124 })).resolves.toMatchObject({
			port: 8124,
		});
		await expect(host.server.methods.settings(undefined)).resolves.toMatchObject({ port: 8124 });
		await expect(host.models.methods.listModels(undefined)).resolves.toHaveLength(1);
		await expect(host.server.methods.usage(undefined)).resolves.toMatchObject({
			system: { cpuPercent: 1 },
		});
		await expect(host.server.methods.hardwareProfile(undefined)).resolves.toMatchObject({
			name: "Test machine",
		});
		await expect(host.server.methods.listDownloads(undefined)).resolves.toEqual([]);
		await expect(host.server.methods.listCatalog(undefined)).rejects.toMatchObject({
			code: "UNAVAILABLE",
			message: "No model catalog is available.",
		});
		await expect(
			host.models.methods.removeModel({ id: model.id, mode: "registry-only" }),
		).resolves.toEqual({ ok: true });
		await vi.waitFor(() => expect(host.models.getState().models).toEqual([]), WAIT);
		await vi.waitFor(() => expect(host.provider()!.implementation!.read()).toBeUndefined(), WAIT);
	});

	it("disconnects, connects and retries the server", async () => {
		const host = await boot();
		await host.models.methods.addModel({
			path: await gguf(await temporaryDirectory(), "e.gguf"),
		});

		await host.server.methods.disconnect(undefined);
		await vi.waitFor(
			() => expect(host.server.getState().status).toEqual({ status: "disconnected" }),
			WAIT,
		);
		await host.server.methods.connect(undefined);
		await expect(host.server.methods.status(undefined)).resolves.not.toEqual({
			status: "disconnected",
		});
		await expect(host.server.methods.retry(undefined)).resolves.toEqual({ ok: true });
	});

	it("only registers the llama-router as a kernel/daemon (not import)", async () => {
		const host = await boot();

		const keys = Object.keys(
			host.main.kernelSdk.domainObjects.get(KernelDaemons)!.getState().daemons,
		).filter((key) => key.startsWith("kilo.local-inference/"));
		expect(keys).toEqual([ROUTER_DAEMON_KEY]);
	});

	it("imports Anaconda Desktop models in plugin start() without waiting for windowShown", async () => {
		const host = await boot({ windowShown: false });
		await vi.waitFor(() => expect(host.importModels).toHaveBeenCalledOnce(), WAIT);
		expect(host.storage.saved.get("models")).toMatchObject({ anacondaDesktopModelsImported: true });
	});

	it("tears down usage and service in stop(), even while import is still in flight", async () => {
		let finishImport!: () => void;
		let addModel!: (input: { path: string; name?: string }) => Promise<unknown>;
		const importStarted = vi.fn(
			(add: (input: { path: string; name?: string }) => Promise<unknown>) => {
				addModel = add;
				return new Promise<void>((resolve) => {
					finishImport = resolve;
				});
			},
		);
		const disposeUsage = vi.fn();
		const host = await boot({
			windowShown: false,
			importAnacondaDesktopModels: importStarted,
			usage: () => ({
				read: async () => ({
					system: {
						cpuPercent: 1,
						cpuSpeedGHz: null,
						gpuMemoryUsedBytes: null,
						gpuMemoryTotalBytes: null,
						memoryUsedBytes: 1,
						memoryTotalBytes: 2,
					},
				}),
				dispose: disposeUsage,
			}),
		});
		await vi.waitFor(() => expect(importStarted).toHaveBeenCalledOnce(), WAIT);

		await host.main.stop();

		expect(disposeUsage).toHaveBeenCalledOnce();
		expect(host.proxy.close).toHaveBeenCalled();

		await addModel({ path: "/tmp/should-not-be-added.gguf", name: "Stale" });
		finishImport();
		await host.main.flush();
		expect(host.storage.saved.get("models")).not.toMatchObject({
			anacondaDesktopModelsImported: true,
		});
		expect(
			(host.storage.saved.get("models") as { models?: unknown[] } | undefined)?.models ?? [],
		).toEqual([]);
	});

	it("opens its settings section when the agent calls its tool", async () => {
		const host = await boot();

		await expect(host.callTool(OPEN_SETTINGS_TOOL)).resolves.toEqual({ opened: true });

		expect(host.openSettings).toHaveBeenCalledWith(LOCAL_MODEL_SERVER_SETTINGS_SECTION);
	});

	it("takes over origin's registry and downloaded models once", async () => {
		const root = await temporaryDirectory();
		const originDir = path.join(root, "local-inference");
		const storageDir = path.join(root, "kilo.local-inference");
		await mkdir(path.join(originDir, "models"), { recursive: true });
		await mkdir(storageDir, { recursive: true });
		const downloaded = path.join(originDir, "models", "qwen.gguf");
		await writeFile(downloaded, "GGUF");
		await writeFile(
			path.join(originDir, "models.json"),
			JSON.stringify({
				models: [
					{
						id: "qwen-1",
						name: "Qwen",
						path: downloaded,
						available: true,
						addedAt: 1,
						managedFile: true,
					},
				],
				enabled: false,
				settings: { port: 8123 },
				anacondaDesktopModelsImported: true,
			}),
		);

		const host = await boot({
			storageDir,
			originStorageDir: (dir) => path.join(dir, "..", "local-inference"),
		});

		expect(host.models.getState().models).toEqual([
			expect.objectContaining({
				id: "qwen-1",
				path: path.join(storageDir, "models", "qwen.gguf"),
				available: true,
			}),
		]);
		await expect(host.server.methods.settings(undefined)).resolves.toMatchObject({ port: 8123 });
		expect(host.storage.saved.get("models")).toMatchObject({ importedFromOrigin: true });
	});

	describe("context limits", () => {
		/** Boots with one registered model (seeded through origin's registry). */
		async function bootWithModel(
			model: Record<string, unknown>,
			plugins: readonly PluginRegistration[] = [],
		) {
			const root = await temporaryDirectory();
			const originDir = path.join(root, "local-inference");
			await mkdir(path.join(originDir, "models"), { recursive: true });
			const file = await gguf(path.join(originDir, "models"), "m.gguf");
			await writeFile(
				path.join(originDir, "models.json"),
				JSON.stringify({
					models: [{ id: "m-1", name: "M", path: file, available: true, addedAt: 1, ...model }],
					anacondaDesktopModelsImported: true,
				}),
			);
			return boot({
				storageDir: path.join(root, "kilo.local-inference"),
				originStorageDir: (dir) => path.join(dir, "..", "local-inference"),
				plugins,
			});
		}

		const publishedLimit = (host: Awaited<ReturnType<typeof boot>>) =>
			publishedLimitOf(host, "m-1");

		it("tells Kilo the pinned context and output reserve of every model", async () => {
			const host = await bootWithModel({});

			await vi.waitFor(
				() => expect(publishedLimit(host)).toEqual({ context: 65_536, output: 13_107 }),
				WAIT,
			);
		});

		it("derives the maximum context recorded at download and caps the default by it", async () => {
			const host = await bootWithModel({
				catalog: { modelId: "small", quantizationId: "q4", contextWindowSize: 8192 },
			});

			expect(host.models.getState().models[0]?.maxContextLength).toBe(8192);
			await vi.waitFor(
				() => expect(publishedLimit(host)).toEqual({ context: 8192, output: 1638 }),
				WAIT,
			);
			await vi.waitFor(
				() =>
					expect(host.router.ensureRunning).toHaveBeenCalledWith(
						[expect.objectContaining({ maxContextLength: 8192 })],
						expect.anything(),
					),
				WAIT,
			);
		});

		it("derives an older download's maximum context from the catalog once it is read", async () => {
			// Signed out, so the background tool-calling refresh doesn't read it at boot.
			const catalog = catalogStandIn({
				models: [catalogModel({ contextWindowSize: 8192 })],
				access: { status: "signed-out" },
			});
			const host = await bootWithModel(
				{ catalog: { modelId: "llama", quantizationId: "llama-q4" } },
				[catalog.registration],
			);
			expect(host.models.getState().models[0]?.maxContextLength).toBeUndefined();
			await vi.waitFor(
				() => expect(publishedLimit(host)).toEqual({ context: 65_536, output: 13_107 }),
				WAIT,
			);

			await host.server.methods.listCatalog(undefined);

			expect(host.models.getState().models[0]?.maxContextLength).toBe(8192);
			await vi.waitFor(
				() => expect(publishedLimit(host)).toEqual({ context: 8192, output: 1638 }),
				WAIT,
			);
			await vi.waitFor(
				() =>
					expect(host.router.ensureRunning).toHaveBeenLastCalledWith(
						[expect.objectContaining({ maxContextLength: 8192 })],
						expect.anything(),
					),
				WAIT,
			);
		});
	});

	describe("the model catalog", () => {
		it("shows no catalog while none is contributed", async () => {
			const host = await boot();

			expect(host.server.getState().catalogs).toEqual([]);
			await expect(host.server.methods.signInToCatalog(undefined)).resolves.toEqual({
				ok: false,
				reason: "Sign-in is unavailable.",
			});
			await expect(host.server.methods.cancelCatalogSignIn(undefined)).resolves.toBeUndefined();
			await expect(host.server.methods.resolveCatalogAccess(undefined)).resolves.toBeUndefined();
		});

		it("asks the catalog to work out its access", async () => {
			const catalog = catalogStandIn({ access: { status: "resolving" } });
			const host = await boot({ plugins: [catalog.registration] });

			await expect(host.server.methods.resolveCatalogAccess(undefined)).resolves.toBeUndefined();

			expect(catalog.source.resolveAccess).toHaveBeenCalledOnce();
		});

		it("lists the contributed catalog and shows its title and access", async () => {
			const catalog = catalogStandIn();
			const host = await boot({ plugins: [catalog.registration] });

			expect(host.server.getState().catalogs).toEqual([
				{
					source: "test.catalog/catalog",
					title: "Anaconda",
					access: { status: "signed-in", accountKey: "account" },
				},
			]);
			await expect(host.server.methods.listCatalog(undefined)).resolves.toEqual({
				models: [expect.objectContaining({ id: "llama" })],
				total: 1,
			});
		});

		it("recommends models from the catalog named", async () => {
			const catalog = catalogStandIn();
			const host = await boot({ plugins: [catalog.registration] });

			await expect(
				host.server.methods.recommendedModels({ source: "test.catalog/catalog" }),
			).resolves.toMatchObject({
				coding: [{ model: { id: "llama" }, quantizationId: "llama-q4" }],
				small: [],
			});
			await expect(
				host.server.methods.recommendedModels({ source: "test.missing/catalog" }),
			).rejects.toMatchObject({ code: "UNAVAILABLE" });
		});

		it("follows the catalog's access and drops its cached catalog when it changes", async () => {
			const catalog = catalogStandIn({ access: { status: "signed-out" } });
			const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("", { status: 500 }));
			const host = await boot({ fetch, plugins: [catalog.registration] });
			expect(host.server.getState().catalogs[0]?.access).toEqual({ status: "signed-out" });
			await host.server.methods.listCatalog(undefined);

			catalog.setAccess({ status: "signed-in", accountKey: "other" });

			await vi.waitFor(
				() =>
					expect(host.server.getState().catalogs[0]?.access).toEqual({
						status: "signed-in",
						accountKey: "other",
					}),
				WAIT,
			);
			catalog.source.list.mockClear();
			await host.server.methods
				.startDownload({ modelId: "llama", quantizationId: "llama-q4" })
				.catch(() => undefined);
			expect(catalog.source.list).toHaveBeenCalledOnce();
		});

		it("reports a catalog whose access cannot be read as an error", async () => {
			const catalog = catalogStandIn();
			catalog.source.access = () => {
				throw new Error("broken");
			};
			const host = await boot({ plugins: [catalog.registration] });

			expect(host.server.getState().catalogs[0]?.access).toEqual({
				status: "error",
				reason: "broken",
			});
		});

		it("uses the highest-priority catalog", async () => {
			const low = catalogStandIn({ pluginId: "test.low", title: "Low", priority: 1 });
			const high = catalogStandIn({
				pluginId: "test.high",
				title: "High",
				priority: 10,
				models: [catalogModel({ id: "high" })],
			});
			const host = await boot({ plugins: [low.registration, high.registration] });

			expect(host.server.getState().catalogs[0]?.title).toBe("High");
			await expect(host.server.methods.listCatalog(undefined)).resolves.toMatchObject({
				models: [{ id: "high" }],
			});
			expect(low.source.list).not.toHaveBeenCalled();
		});

		it("signs in to the catalog and cancels a sign-in", async () => {
			const catalog = catalogStandIn({ access: { status: "signed-out" } });
			const host = await boot({ plugins: [catalog.registration] });

			await expect(host.server.methods.signInToCatalog(undefined)).resolves.toEqual({ ok: true });
			await host.server.methods.cancelCatalogSignIn(undefined);

			expect(catalog.source.signIn).toHaveBeenCalledOnce();
			expect(catalog.source.cancelSignIn).toHaveBeenCalledOnce();
		});

		it("says sign-in is unavailable when the catalog has none", async () => {
			const catalog = catalogStandIn({ withoutSignIn: true });
			const host = await boot({ plugins: [catalog.registration] });

			await expect(host.server.methods.signInToCatalog(undefined)).resolves.toEqual({
				ok: false,
				reason: "Sign-in is unavailable.",
			});
			await expect(host.server.methods.cancelCatalogSignIn(undefined)).resolves.toBeUndefined();
		});

		it("downloads a catalog model from the catalog's URL into the registry", async () => {
			const catalog = catalogStandIn();
			const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("", { status: 404 }));
			const host = await boot({ fetch, plugins: [catalog.registration] });

			await host.server.methods.startDownload({ modelId: "llama", quantizationId: "llama-q4" });

			await vi.waitFor(
				() =>
					expect(host.server.getState().downloads).toEqual([
						expect.objectContaining({ modelId: "llama", status: "failed" }),
					]),
				WAIT,
			);
			expect(catalog.source.downloadUrl).toHaveBeenCalledWith(
				{ source: "test.catalog/catalog", modelId: "llama", quantizationId: "llama-q4" },
				expect.any(AbortSignal),
			);
			expect(fetch).toHaveBeenCalledWith("https://downloads.test/model.gguf", expect.anything());
			expect(host.server.getState().downloads[0]?.source).toBe("test.catalog/catalog");
		});

		it("shows every catalog and reads, signs in to and downloads from the one named", async () => {
			const first = catalogStandIn({ pluginId: "test.first", title: "First", priority: 10 });
			const second = catalogStandIn({
				pluginId: "test.second",
				title: "Second",
				priority: 1,
				access: { status: "signed-out" },
				models: [catalogModel({ id: "second" })],
			});
			const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("", { status: 404 }));
			const host = await boot({ fetch, plugins: [first.registration, second.registration] });

			expect(host.server.getState().catalogs).toEqual([
				expect.objectContaining({ source: "test.first/catalog", title: "First" }),
				{ source: "test.second/catalog", title: "Second", access: { status: "signed-out" } },
			]);
			await expect(
				host.server.methods.listCatalog({ source: "test.second/catalog" }),
			).resolves.toMatchObject({ models: [{ id: "second" }] });
			await host.server.methods.signInToCatalog({ source: "test.second/catalog" });
			expect(second.source.signIn).toHaveBeenCalledOnce();
			expect(first.source.signIn).not.toHaveBeenCalled();

			second.setAccess({ status: "signed-in", accountKey: "other" });
			await vi.waitFor(
				() =>
					expect(host.server.getState().catalogs[1]?.access).toEqual({
						status: "signed-in",
						accountKey: "other",
					}),
				WAIT,
			);

			await host.server.methods.startDownload({
				source: "test.second/catalog",
				modelId: "second",
				quantizationId: "llama-q4",
			});
			await vi.waitFor(() => expect(second.source.downloadUrl).toHaveBeenCalled(), WAIT);
			expect(first.source.downloadUrl).not.toHaveBeenCalled();
		});
	});

	describe("coding tools for catalog models without tool calling", () => {
		const NO_TOOLS = { chat: true, embedding: false, vision: false, toolCalling: false };
		const UNKNOWN = { chat: true, embedding: false, vision: false };
		const HOUR = 60 * 60 * 1000;

		/** Boots with one catalog model registered as if downloaded; `catalog` is its saved ref. */
		async function bootWithCatalogModel(
			catalog: Record<string, unknown>,
			models = [catalogModel()],
			options: { access?: ModelCatalogAccess; now?: () => number } = {},
		) {
			const file = await gguf(await temporaryDirectory(), "catalog.gguf");
			const stand = catalogStandIn({
				models,
				...(options.access ? { access: options.access } : {}),
			});
			const host = await boot({
				plugins: [stand.registration],
				...(options.now ? { now: options.now } : {}),
				importAnacondaDesktopModels: async (add) => {
					await add({
						path: file,
						name: "Catalog model",
						catalog: { modelId: "llama", quantizationId: "llama-q4", ...catalog },
					});
				},
			});
			await vi.waitFor(() => expect(host.models.getState().models).toHaveLength(1), WAIT);
			return { host, stand, model: host.models.getState().models[0]! };
		}
		const listedToolCalling = (host: Awaited<ReturnType<typeof boot>>) =>
			host.models.getState().models[0]?.catalog?.toolCalling;
		const savedToolCalling = (host: Awaited<ReturnType<typeof boot>>) =>
			(host.storage.saved.get("models") as { models: LocalModel[] }).models[0]?.catalog
				?.toolCalling;

		it("saves an older download's answer from its catalog soon after start, and enforces it", async () => {
			const { host, stand, model } = await bootWithCatalogModel({}, [
				catalogModel({ capabilities: NO_TOOLS }),
			]);

			await vi.waitFor(() => expect(listedToolCalling(host)).toBe(false), WAIT);
			expect(savedToolCalling(host)).toBe(false);
			expect(stand.source.list).toHaveBeenCalledOnce();
			await host.models.methods.updateModel({
				id: model.id,
				settings: { includeKiloContext: true },
			});
			expect(host.proxy.includeKiloContext(model.id)).toBe(false);
		});

		it("follows the catalog's answer on every read, keeping it for a model the catalog dropped", async () => {
			const { host, stand } = await bootWithCatalogModel({ toolCalling: false });
			// The catalog now says the model calls tools.
			await vi.waitFor(() => expect(savedToolCalling(host)).toBe(true), WAIT);

			stand.setModels([]);
			await host.server.methods.listCatalog(undefined);
			expect(savedToolCalling(host)).toBe(true);

			stand.setModels([catalogModel({ capabilities: UNKNOWN })]);
			await host.server.methods.listCatalog(undefined);
			await vi.waitFor(() => expect(listedToolCalling(host)).toBeUndefined(), WAIT);
			expect(savedToolCalling(host)).toBeUndefined();
		});

		it("reads the catalog on its own at most once a day", async () => {
			let now = 1_000 * HOUR;
			const { host, stand } = await bootWithCatalogModel({ toolCalling: true }, undefined, {
				now: () => now,
			});
			await vi.waitFor(() => expect(stand.source.list).toHaveBeenCalledOnce(), WAIT);

			stand.setAccess({ status: "signed-in", accountKey: "account" });
			await host.main.flush();
			expect(stand.source.list).toHaveBeenCalledOnce();

			now += 25 * HOUR;
			stand.setAccess({ status: "signed-in", accountKey: "account" });
			await vi.waitFor(() => expect(stand.source.list).toHaveBeenCalledTimes(2), WAIT);
		});

		it("reads the catalog at most once a day even when it never states the model's tool calling", async () => {
			let now = 1_000 * HOUR;
			const { host, stand } = await bootWithCatalogModel(
				{},
				[catalogModel({ capabilities: UNKNOWN })],
				{ now: () => now },
			);
			await vi.waitFor(() => expect(stand.source.list).toHaveBeenCalledOnce(), WAIT);
			expect(listedToolCalling(host)).toBeUndefined();

			stand.setAccess({ status: "signed-in", accountKey: "account" });
			await host.main.flush();
			expect(stand.source.list).toHaveBeenCalledOnce();

			now += 25 * HOUR;
			stand.setAccess({ status: "signed-in", accountKey: "account" });
			await vi.waitFor(() => expect(stand.source.list).toHaveBeenCalledTimes(2), WAIT);
		});

		it("waits for sign-in before reading the catalog", async () => {
			const { host, stand } = await bootWithCatalogModel(
				{},
				[catalogModel({ capabilities: NO_TOOLS })],
				{
					access: { status: "signed-out" },
				},
			);
			await host.main.flush();
			expect(stand.source.list).not.toHaveBeenCalled();

			stand.setAccess({ status: "signed-in", accountKey: "account" });

			await vi.waitFor(() => expect(listedToolCalling(host)).toBe(false), WAIT);
		});

		it("keeps them off, and refuses to save them on, when the download saved no tool calling", async () => {
			// Signed out, so only the saved answer is known.
			const { host, model } = await bootWithCatalogModel({ toolCalling: false }, undefined, {
				access: { status: "signed-out" },
			});

			await expect(
				host.models.methods.updateModel({
					id: model.id,
					settings: { includeKiloContext: true, temperature: 0.2 },
				}),
			).resolves.toEqual(expect.objectContaining({ settings: { temperature: 0.2 } }));
			expect(host.proxy.includeKiloContext(model.id)).toBe(false);
		});

		it("hides their context from Kilo, which would count the prompt and tools the proxy strips", async () => {
			const { host, model } = await bootWithCatalogModel({ toolCalling: false }, undefined, {
				access: { status: "signed-out" },
			});

			await vi.waitFor(
				() => expect(publishedLimitOf(host, model.id)).toEqual({ context: 0, output: 13_107 }),
				WAIT,
			);
			// People still see the context llama.cpp runs with.
			expect(host.provider()?.implementation?.read()?.contextWindows).toEqual({
				[model.id]: 65_536,
			});
		});

		it("shows Kilo the context again once a catalog read says the model calls tools", async () => {
			const { host, model } = await bootWithCatalogModel({ toolCalling: false });

			await vi.waitFor(
				() => expect(publishedLimitOf(host, model.id)).toEqual({ context: 65_536, output: 13_107 }),
				WAIT,
			);
		});

		it("republishes an older download's maximum context from a background read that leaves its tool calling as it was", async () => {
			// Saved before the context window was recorded; the read repeats its tool calling.
			const { host, stand, model } = await bootWithCatalogModel({ toolCalling: true }, [
				catalogModel({ contextWindowSize: 8192 }),
			]);

			await vi.waitFor(() => expect(stand.source.list).toHaveBeenCalledOnce(), WAIT);
			await vi.waitFor(
				() => expect(publishedLimitOf(host, model.id)).toEqual({ context: 8192, output: 1638 }),
				WAIT,
			);
			expect(host.models.getState().models[0]?.maxContextLength).toBe(8192);
		});

		it("shows an older download's maximum context again when a read after an account change repeats it", async () => {
			const { host, stand } = await bootWithCatalogModel({ toolCalling: true }, [
				catalogModel({ contextWindowSize: 8192 }),
			]);
			const listedMax = () => host.models.getState().models[0]?.maxContextLength;
			await vi.waitFor(() => expect(listedMax()).toBe(8192), WAIT);

			// The account change forgets the snapshot, so the maximum is unknown again.
			stand.setAccess({ status: "signed-in", accountKey: "other" });
			await vi.waitFor(() => expect(listedMax()).toBeUndefined(), WAIT);

			await host.server.methods.listCatalog(undefined);
			await vi.waitFor(() => expect(listedMax()).toBe(8192), WAIT);
		});

		it("leaves them to the person when the model can call tools", async () => {
			const { host, model } = await bootWithCatalogModel({ toolCalling: true });

			await host.models.methods.updateModel({
				id: model.id,
				settings: { includeKiloContext: false },
			});
			expect(host.proxy.includeKiloContext(model.id)).toBe(false);

			await host.models.methods.updateModel({
				id: model.id,
				settings: { includeKiloContext: true },
			});
			// On is the default, so it is saved as no setting at all.
			expect(host.proxy.includeKiloContext(model.id)).not.toBe(false);
		});
	});

	describe("launch recipes", () => {
		const model = { id: "m", name: "M", path: "/m.gguf", available: true, addedAt: 0 };

		it("hands the router the highest-priority recipe for a model", async () => {
			const low = launchRecipeStandIn(
				"test.low",
				() => ({ title: "Low", llamaFlags: { a: "1" } }),
				{
					priority: 1,
				},
			);
			const high = launchRecipeStandIn(
				"test.high",
				(candidate) => (candidate.id === "m" ? { title: "High", llamaFlags: { b: "2" } } : null),
				{ priority: 10 },
			);
			const host = await boot({ plugins: [low.registration, high.registration] });

			expect(host.router.launchRecipe(model)).toMatchObject({ title: "High" });
			expect(host.router.launchRecipe({ ...model, id: "other" })).toMatchObject({ title: "Low" });
		});

		it("reconciles the router and updates listed models when a recipe changes", async () => {
			const recipes = launchRecipeStandIn("test.recipes", () => null);
			const host = await boot({ plugins: [recipes.registration] });
			await host.models.methods.addModel({
				path: await gguf(await temporaryDirectory(), "a.gguf"),
			});
			expect((await host.models.methods.listModels(undefined))[0]?.launchRecipe).toBeUndefined();
			const calls = host.router.ensureRunning.mock.calls.length;

			recipes.setRecipe(() => ({
				title: "Tuned",
				contextLength: 65_536,
				sampling: { temperature: 0.6, topP: 0.9 },
				llamaFlags: { "spec-type": "draft-mtp", port: "9999" },
			}));

			await vi.waitFor(
				() => expect(host.router.ensureRunning.mock.calls.length).toBeGreaterThan(calls),
				WAIT,
			);
			const [listed] = await host.models.methods.listModels(undefined);
			expect(listed?.launchRecipe).toEqual({
				title: "Tuned",
				contextLength: 65_536,
				sampling: { temperature: 0.6, topP: 0.9 },
				llamaFlags: { "spec-type": "draft-mtp" },
			});
			expect(host.models.getState().models[0]?.launchRecipe).toEqual(listed?.launchRecipe);
		});

		it("tells the proxy each model's context as its preset launches it", async () => {
			const recipes = launchRecipeStandIn("test.recipes", () => null);
			const host = await boot({ plugins: [recipes.registration] });
			const added = await host.models.methods.addModel({
				path: await gguf(await temporaryDirectory(), "a.gguf"),
			});

			expect(host.proxy.options().getContextLength?.(added.id)).toBe(DEFAULT_LOCAL_CONTEXT_LENGTH);

			recipes.setRecipe(() => ({ title: "Tuned", contextLength: 16_384 }));
			await vi.waitFor(
				() => expect(host.proxy.options().getContextLength?.(added.id)).toBe(16_384),
				WAIT,
			);
			expect(host.proxy.options().getContextLength?.("unknown")).toBeUndefined();
		});

		it("skips a launch recipe that violates the schema without breaking model sync", async () => {
			const { logger, warnings } = recordingLogger();
			const bad = launchRecipeStandIn("test.bad", () => ({
				title: "Broken",
				sampling: { topK: 500 },
				llamaFlags: { "batch-size": "1024\nhost = 0.0.0.0" },
			}));
			const host = await boot({ logger, plugins: [bad.registration] });
			await host.models.methods.addModel({
				path: await gguf(await temporaryDirectory(), "a.gguf"),
			});

			const [listed] = await host.models.methods.listModels(undefined);
			expect(listed?.launchRecipe).toBeUndefined();
			expect(host.models.getState().models).toHaveLength(1);
			expect(warnings.flat().join("\n")).toContain("invalid recipe");
		});
	});

	describe("llama.cpp", () => {
		const env = process.env["LOCAL_LLAMA_SERVER_PATH"];
		afterEach(() => {
			if (env === undefined) delete process.env["LOCAL_LLAMA_SERVER_PATH"];
			else process.env["LOCAL_LLAMA_SERVER_PATH"] = env;
		});

		async function executable(name: string) {
			const file = path.join(await temporaryDirectory(), name);
			await writeFile(file, "");
			await chmod(file, 0o755);
			return file;
		}

		it("comes from the highest-priority runtime that provides it", async () => {
			delete process.env["LOCAL_LLAMA_SERVER_PATH"];
			const working = await executable("llama-server");
			const failing = vi.fn(async (): Promise<string> => {
				throw new Error("no conda");
			});
			const fallback = vi.fn(async () => working);
			const { logger, warnings } = recordingLogger();
			const host = await boot({
				logger,
				plugins: [
					runtimeStandIn("test.fallback", fallback, { title: "Fallback", priority: 1 }),
					runtimeStandIn("test.conda", failing, { title: "Conda", priority: 10 }),
				],
			});

			await expect(host.router.resolveExecutable()).resolves.toBe(working);
			expect(failing).toHaveBeenCalledOnce();
			expect(warnings.flat().join("\n")).toContain("Could not get llama.cpp from Conda: no conda");
		});

		it("comes from LOCAL_LLAMA_SERVER_PATH first", async () => {
			const override = await executable("custom-llama-server");
			process.env["LOCAL_LLAMA_SERVER_PATH"] = override;
			const runtime = vi.fn(async () => "/never");
			const host = await boot({ plugins: [runtimeStandIn("test.conda", runtime)] });

			await expect(host.router.resolveExecutable()).resolves.toBe(override);
			expect(runtime).not.toHaveBeenCalled();
		});

		it("is unavailable without a runtime", async () => {
			delete process.env["LOCAL_LLAMA_SERVER_PATH"];
			const host = await boot();

			await expect(host.router.resolveExecutable()).rejects.toThrow(
				"The local inference runtime is unavailable.",
			);
		});
	});

	describe("without the plugins it works with", () => {
		it("activates without kilo.core, kilo.shell, kilo.chat, catalogs or runtimes, saying nothing", async () => {
			const { logger, warnings, errors } = recordingLogger();
			const host = await boot({ withoutCore: true, withoutShell: true, logger });
			const model = await host.models.methods.addModel({
				path: await gguf(await temporaryDirectory(), "f.gguf"),
			});

			await host.server.methods.prepare({ modelId: model.id });

			expect(host.provider()).toBeUndefined();
			expect(host.tool(OPEN_SETTINGS_TOOL)).toBeUndefined();
			expect(host.server.getState().catalogs).toEqual([]);
			expect(ownMessages(warnings)).toEqual([]);
			expect(ownMessages(errors)).toEqual([]);
		});

		it("opens nothing from its tool without kilo.shell", async () => {
			const host = await boot({ withoutShell: true });

			await expect(host.callTool(OPEN_SETTINGS_TOOL)).resolves.toEqual({ opened: true });
			expect(host.openSettings).not.toHaveBeenCalled();
		});
	});
});
