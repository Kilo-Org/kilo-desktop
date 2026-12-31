import { useQueries, useQuery } from "@tanstack/react-query";
import { createElement, useEffect, useRef } from "react";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import type {
	Composer,
	ModelSourceCatalogBadge,
	ModelSourceCatalogModel,
	ModelSourceCatalogNotice,
	ModelSourceImplementation,
	ModelSourceQuantization,
	ModelSourceState,
	ModelSourceStateProps,
} from "@kilo-desktop/plugin-chat/contracts";
import { Models, modelKey, type ModelsState } from "@kilo-desktop/plugin-core/contracts";
import type { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import {
	codingToolsSettingKey,
	LOCAL_AI_PROVIDER_ID,
	LOCAL_MODEL_SERVER_SETTINGS_SECTION,
	LocalModels,
	MODEL_CATALOG_FLAG,
	ModelCatalogs,
	ModelServer,
	matchesDownloadIdentity,
	quantizationDownloadBytes,
	type LocalInferenceHardwareProfile,
	type LocalModel,
	type LocalModelsState,
	type ModelCatalogEntry,
	type ModelCatalogSummary,
	type ModelDownload,
	type ModelDownloadIdentity,
	type ModelServerState,
} from "../contracts/index";
import { evaluateCatalogModel } from "../shared/catalog/model-compatibility";
import { isTextModel, sortCatalogModels } from "../shared/catalog/model-recommendations";
import { lacksToolCalling } from "../shared/catalog/tool-calling";
import { catalogListQueryOptions, catalogRead } from "./catalog/catalog-query";
import { parseLocalInferenceStatus } from "./local-model-loading-copy";
import {
	localInferenceQueryOptions,
	useFlag,
	useLocalInference,
	useLocalModelsState,
	useModelCatalogsState,
} from "./local-inference";
import { formatParameterCount } from "./models/model-format";
import {
	parsePendingCatalogModelId,
	pendingCatalogModelId,
	type PickerDownloadTracker,
} from "./PickerDownloadTracker";

const PENDING: ModelSourceState = { status: null, modelIds: [], pending: true };
const CATALOG_ID_SEP = "\u0000";

/**
 * How long a prompt waits on a downloading model without seeing any change in
 * its download before it fails: a download whose record vanished, or one that
 * settles without ever registering, must not hold the prompt forever.
 */
const MODEL_DOWNLOAD_IDLE_TIMEOUT_MS = 15 * 60_000;

const selectStatus = (state: ModelServerState) => state.status;
const selectModelIds = (state: LocalModelsState) =>
	state.models
		.filter((model) => model.available)
		.map((model) => model.id)
		.join("\n");
// Catalog models that can't call tools never get coding tools (see `lacksToolCalling`).
const selectLockedChatOnlyIds = (state: LocalModelsState) =>
	state.models
		.filter((model) => model.available && lacksToolCalling(model))
		.map((model) => model.id)
		.join("\n");
// The proxy also strips tools and Kilo's instructions when a model turns them off.
const selectChatOnlyIds = (state: LocalModelsState) =>
	state.models
		.filter(
			(model) =>
				model.available &&
				(lacksToolCalling(model) || model.settings?.includeKiloContext === false),
		)
		.map((model) => model.id)
		.join("\n");
const selectRegisteredLocalIds = (state: ModelsState) =>
	Object.values(state.models)
		.filter((info) => info.aiProviderId === LOCAL_AI_PROVIDER_ID)
		.map((info) => info.modelId)
		.sort()
		.join("\n");
const splitIds = (ids: string | null | undefined) => (ids ? ids.split("\n") : []);

function encodeCatalogEntryId(source: string, modelId: string): string {
	return `${source}${CATALOG_ID_SEP}${modelId}`;
}

function decodeCatalogEntryId(
	id: string,
): { readonly source: string; readonly modelId: string } | null {
	const index = id.indexOf(CATALOG_ID_SEP);
	if (index <= 0 || index >= id.length - 1) return null;
	return { source: id.slice(0, index), modelId: id.slice(index + 1) };
}

function findMatchingInstalledModel(
	installed: readonly LocalModel[],
	identity: ModelDownloadIdentity,
	defaultSource: string | undefined,
): LocalModel | undefined {
	return installed.find(
		(model) =>
			model.available &&
			model.catalog !== undefined &&
			matchesDownloadIdentity(identity, model.catalog, defaultSource),
	);
}

function findMatchingDownload(
	downloads: readonly ModelDownload[],
	identity: ModelDownloadIdentity,
	defaultSource: string | undefined,
): ModelDownload | undefined {
	return downloads.find((download) => matchesDownloadIdentity(identity, download, defaultSource));
}

function buildPickerCatalogModels({
	catalogEntries,
	hardware,
	installedModels,
	registeredLocalIds,
	hasKiloModelsDomain,
	downloads,
	defaultSource,
}: {
	readonly catalogEntries: readonly {
		readonly source: string;
		readonly title: string;
		readonly icon?: string;
		readonly models: readonly ModelCatalogEntry[];
	}[];
	readonly hardware: LocalInferenceHardwareProfile | undefined;
	readonly installedModels: readonly LocalModel[];
	readonly registeredLocalIds: ReadonlySet<string>;
	readonly hasKiloModelsDomain: boolean;
	readonly downloads: readonly ModelDownload[];
	readonly defaultSource: string | undefined;
}): { readonly models: readonly ModelSourceCatalogModel[]; readonly meta: CatalogMetaMap } {
	const meta: CatalogMetaMap = new Map();
	if (!hardware || catalogEntries.length === 0) return { models: [], meta };
	const results: ModelSourceCatalogModel[] = [];
	let recommendedRank = 0;

	for (const { source, title, icon, models } of catalogEntries) {
		const textModels = models.filter(isTextModel);
		const sorted = sortCatalogModels(textModels, hardware, "best-fit");
		for (const { model, compatibility } of sorted) {
			if (!compatibility) continue;
			const compatibleQuants: ModelSourceQuantization[] = [];
			const quantLabels = new Map<string, string>();
			for (const quant of model.quantizations) {
				const fits = evaluateCatalogModel({ ...model, quantizations: [quant] }, hardware);
				if (!fits) continue;
				const identity: ModelDownloadIdentity = {
					source,
					modelId: model.id,
					quantizationId: quant.id,
				};
				const installed = findMatchingInstalledModel(installedModels, identity, defaultSource);
				const readyInKilo =
					installed !== undefined && (!hasKiloModelsDomain || registeredLocalIds.has(installed.id));
				const activeDownload = findMatchingDownload(downloads, identity, defaultSource);
				const downloadState =
					activeDownload &&
					(activeDownload.status === "downloading" || activeDownload.status === "verifying")
						? {
								phase: activeDownload.status,
								downloadedBytes: activeDownload.transferredBytes,
								totalBytes: activeDownload.totalBytes,
							}
						: undefined;
				quantLabels.set(quant.id, quant.method);
				compatibleQuants.push({
					id: quant.id,
					label: quant.method,
					sizeBytes: quantizationDownloadBytes(quant),
					recommended: quant.id === compatibility.quantization.id,
					targetModelId: readyInKilo ? installed.id : pendingCatalogModelId(identity),
					...(readyInKilo
						? { installedModelId: installed.id, pendingModelId: pendingCatalogModelId(identity) }
						: {}),
					...(downloadState ? { download: downloadState } : {}),
				});
			}
			if (compatibleQuants.length === 0) continue;
			const defaultQuant =
				compatibleQuants.find((q) => q.id === compatibility.quantization.id) ??
				compatibleQuants[0]!;
			const subtitleParts = [
				model.publisher || undefined,
				model.numParameters > 0 ? formatParameterCount(model.numParameters) : undefined,
			].filter((part): part is string => Boolean(part));
			const catalogModelId = encodeCatalogEntryId(source, model.id);
			meta.set(catalogModelId, {
				name: model.name,
				sourceTitle: title,
				sourceIcon: icon ?? title,
				quantLabels,
			});
			const chatOnly = model.capabilities.toolCalling === false;
			results.push({
				id: catalogModelId,
				name: model.name,
				sourceTitle: title,
				sourceIcon: icon ?? title,
				...(model.description ? { description: model.description } : {}),
				...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(" · ") } : {}),
				attachments: model.capabilities.vision,
				...(chatOnly ? { chatOnly: true, lockedChatOnly: true } : {}),
				recommendedIndex: recommendedRank++,
				defaultQuantizationId: defaultQuant.id,
				quantizations: compatibleQuants,
			});
		}
	}
	return { models: results, meta };
}

function buildInstalledModelBadges(
	installedModels: readonly LocalModel[],
	catalogs: readonly ModelCatalogSummary[],
	defaultSource: string | undefined,
): Readonly<Record<string, ModelSourceCatalogBadge>> {
	if (installedModels.length === 0 || catalogs.length === 0) return {};
	const bySource = new Map(catalogs.map((summary) => [summary.source, summary]));
	const badges: Record<string, ModelSourceCatalogBadge> = {};
	for (const model of installedModels) {
		if (!model.available || !model.catalog) continue;
		const source = model.catalog.source ?? defaultSource;
		const summary = source ? bySource.get(source) : undefined;
		if (!summary) continue;
		badges[model.id] = {
			title: summary.title,
			icon: summary.icon ?? summary.title,
		};
	}
	return badges;
}

function buildCatalogNotices(
	catalogs: readonly ModelCatalogSummary[],
	signIn: (source: string) => void,
): readonly ModelSourceCatalogNotice[] {
	const notices: ModelSourceCatalogNotice[] = [];
	for (const summary of catalogs) {
		if (summary.access.status === "signed-out") {
			notices.push({
				id: summary.source,
				title: `Sign in to ${summary.title}`,
				description: `Browse and download local models from ${summary.title}`,
				actionLabel: "Sign in",
				onAction: () => signIn(summary.source),
			});
		} else if (summary.access.status === "error") {
			notices.push({
				id: summary.source,
				title: `Sign in to ${summary.title}`,
				description: summary.access.reason,
				actionLabel: "Retry",
				onAction: () => signIn(summary.source),
			});
		}
	}
	return notices;
}

type CatalogMetaMap = Map<
	string,
	{
		readonly name: string;
		readonly sourceTitle: string;
		readonly sourceIcon: string;
		readonly quantLabels: ReadonlyMap<string, string>;
	}
>;

/** A box the plugin owns; the State renderer republishes the catalog's labels in an effect. */
type CatalogMetaRef = { current: CatalogMetaMap };

function LocalModelSourceState({
	children,
	catalogMetaRef,
}: ModelSourceStateProps & { readonly catalogMetaRef: CatalogMetaRef }) {
	const catalogEnabled = useFlag(MODEL_CATALOG_FLAG);
	const client = useLocalInference();
	const catalogsHandle = useDomainObject(ModelCatalogs);
	const status = useDomainObjectState(ModelServer, selectStatus);
	const modelIds = useDomainObjectState(LocalModels, selectModelIds);
	const chatOnlyIds = useDomainObjectState(LocalModels, selectChatOnlyIds);
	const lockedChatOnlyIds = useDomainObjectState(LocalModels, selectLockedChatOnlyIds);
	const installedModels = useLocalModelsState((state) => state.models) ?? [];
	const downloads = useModelCatalogsState((state) => state.downloads) ?? [];
	const catalogs = useModelCatalogsState((state) => state.catalogs) ?? [];
	const registeredIdsRaw = useDomainObjectState(Models, selectRegisteredLocalIds);
	const hasKiloModelsDomain = registeredIdsRaw !== null && registeredIdsRaw !== undefined;
	const registeredLocalIds = new Set(splitIds(registeredIdsRaw));

	const resolvedSourcesRef = useRef(new Set<string>());
	useEffect(() => {
		if (!catalogEnabled || !catalogsHandle) return;
		for (const summary of catalogs) {
			if (summary.access.status !== "resolving") continue;
			if (resolvedSourcesRef.current.has(summary.source)) continue;
			resolvedSourcesRef.current.add(summary.source);
			void catalogsHandle.methods.resolveAccess({ source: summary.source }).catch(() => {
				// Forget the attempt so the next state change tries again: a source
				// left "resolving" would spin the rail until the window reloads.
				resolvedSourcesRef.current.delete(summary.source);
			});
		}
	}, [catalogEnabled, catalogs, catalogsHandle]);

	const hardwareQuery = useQuery({
		...localInferenceQueryOptions(client, "hardwareProfile"),
		enabled: catalogEnabled && catalogs.some((c) => c.access.status === "signed-in"),
		retry: false,
		staleTime: 5 * 60 * 1_000,
	});

	const signedInCatalogs = catalogEnabled
		? catalogs.filter((summary) => summary.access.status === "signed-in")
		: [];
	const catalogQueries = useQueries({
		queries: signedInCatalogs.map((summary) =>
			catalogListQueryOptions(client, catalogRead(summary)),
		),
	});

	const catalogEntries = signedInCatalogs.flatMap((summary, index) => {
		const data = catalogQueries[index]?.data;
		return data
			? [
					{
						source: summary.source,
						title: summary.title,
						...(summary.icon ? { icon: summary.icon } : {}),
						models: data.models,
					},
				]
			: [];
	});
	const defaultSource = catalogs[0]?.source;
	const catalogListing = buildPickerCatalogModels({
		catalogEntries,
		hardware: hardwareQuery.data,
		installedModels,
		registeredLocalIds,
		hasKiloModelsDomain,
		downloads,
		defaultSource,
	});
	// Replacing the box's map (rather than writing into a shared one while
	// rendering) keeps render pure and drops the labels of models a catalog no
	// longer lists.
	useEffect(() => {
		catalogMetaRef.current = catalogListing.meta;
	}, [catalogMetaRef, catalogListing.meta]);

	if (status === null || status === undefined || modelIds === null || modelIds === undefined) {
		return children(PENDING);
	}

	if (!catalogEnabled) {
		return children({
			status: parseLocalInferenceStatus(status),
			modelIds: splitIds(modelIds),
			pending: false,
			chatOnlyModelIds: splitIds(chatOnlyIds),
			lockedChatOnlyModelIds: splitIds(lockedChatOnlyIds),
		});
	}

	const catalogModels = catalogListing.models;
	const modelBadges = buildInstalledModelBadges(installedModels, catalogs, defaultSource);
	const catalogNotices = buildCatalogNotices(catalogs, (source) => {
		void catalogsHandle?.methods.signIn({ source }).catch(() => undefined);
	});
	const catalogLoading =
		catalogs.some((c) => c.access.status === "resolving") ||
		(signedInCatalogs.length > 0 &&
			(hardwareQuery.isLoading || catalogQueries.some((q) => q.isLoading)));

	return children({
		status: parseLocalInferenceStatus(status),
		modelIds: splitIds(modelIds),
		pending: false,
		chatOnlyModelIds: splitIds(chatOnlyIds),
		lockedChatOnlyModelIds: splitIds(lockedChatOnlyIds),
		catalogModels,
		modelBadges,
		catalogLoading,
		catalogNotices,
	});
}

/**
 * The Local Model Server in the composer (`kilo.chat/model-source`): its
 * status, installed models, hardware-compatible downloadable catalog models,
 * Start when the rail is chosen, downloading + loading a model before a prompt
 * for it is sent, and opening a model's settings at its coding tools.
 */
export function localModelSource(
	server: () => DomainObjectHandle<typeof ModelServer> | null,
	catalogs: () => DomainObjectHandle<typeof ModelCatalogs> | null,
	localModels: () => DomainObjectHandle<typeof LocalModels> | null,
	kiloModels: () => DomainObjectHandle<typeof Models> | null,
	_composer: () => DomainObjectHandle<typeof Composer> | null,
	navigation: () => DomainObjectHandle<typeof Navigation> | null,
	tracker: PickerDownloadTracker,
): ModelSourceImplementation {
	const catalogMetaRef: CatalogMetaRef = { current: new Map() };

	const methods = () => {
		const handle = server();
		if (!handle) throw new Error("The Local Model Server is unavailable.");
		return handle.methods;
	};

	const catalogMethods = () => {
		const handle = catalogs();
		if (!handle) throw new Error("The Local Model Catalogs are unavailable.");
		return handle.methods;
	};

	async function waitForDownloadAndRegistration(
		identity: ModelDownloadIdentity,
		signal?: AbortSignal,
	): Promise<string> {
		signal?.throwIfAborted();
		const cat = catalogs();
		if (!cat) throw new Error("The Local Model Catalogs are unavailable.");
		const defaultSource = cat.getState().catalogs[0]?.source;

		const check = (): {
			readyModelId?: string;
			error?: Error;
			needsStart?: boolean;
			progress?: string;
			status?: string;
		} => {
			const currentCatalogs = catalogs()?.getState();
			const currentLocal = localModels()?.getState().models ?? [];
			const download = findMatchingDownload(
				currentCatalogs?.downloads ?? [],
				identity,
				defaultSource,
			);
			const progress = download
				? `${download.status}:${download.transferredBytes}:${download.localModelId ?? ""}`
				: undefined;
			const status = download?.status;
			if (download?.status === "failed") {
				return { error: new Error(download.error ?? "Could not download the local model.") };
			}
			if (download?.status === "cancelled") {
				return { error: new Error("The local model download was cancelled.") };
			}
			const installed = findMatchingInstalledModel(currentLocal, identity, defaultSource);
			const candidateId =
				(download?.status === "completed" ? download.localModelId : undefined) ?? installed?.id;
			if (!candidateId) {
				return {
					needsStart: download === undefined,
					...(progress ? { progress } : {}),
					...(status ? { status } : {}),
				};
			}
			const coreModels = kiloModels()?.getState();
			if (coreModels) {
				const key = modelKey({ aiProviderId: LOCAL_AI_PROVIDER_ID, modelId: candidateId });
				if (!coreModels.models[key]) {
					return { ...(progress ? { progress } : {}), ...(status ? { status } : {}) };
				}
			}
			return { readyModelId: candidateId };
		};

		const initial = check();
		if (initial.error) throw initial.error;
		if (initial.readyModelId) return initial.readyModelId;
		if (initial.needsStart) {
			await cat.methods.startDownload(identity);
			if (signal?.aborted) {
				void cat.methods.cancelDownload(identity).catch(() => undefined);
				signal.throwIfAborted();
			}
		}
		signal?.throwIfAborted();

		return new Promise<string>((resolve, reject) => {
			const cleanups: Array<() => void> = [];
			let settled = false;
			let watchdog: ReturnType<typeof setTimeout> | undefined;
			let restarting = false;
			let lastProgress = initial.progress;
			/** The last status seen for this download, to tell "lost mid-flight" from "settled". */
			let lastStatus = initial.status;
			const finish = (fn: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(watchdog);
				for (const stop of cleanups.splice(0)) stop();
				fn();
			};
			const armWatchdog = () => {
				clearTimeout(watchdog);
				watchdog = setTimeout(
					() =>
						finish(() =>
							reject(
								new Error(
									`The local model download did not progress for ${Math.round(
										MODEL_DOWNLOAD_IDLE_TIMEOUT_MS / 60_000,
									)} minutes.`,
								),
							),
						),
					MODEL_DOWNLOAD_IDLE_TIMEOUT_MS,
				);
			};
			const evaluate = () => {
				const next = check();
				if (next.error) {
					finish(() => reject(next.error!));
					return;
				}
				if (next.readyModelId) {
					finish(() => resolve(next.readyModelId!));
					return;
				}
				// A record lost mid-flight (pruned, or dropped by a restart) never
				// registers the model, so ask for the download again. One that settled
				// is only waiting for registration, which the watchdog bounds.
				const lostMidFlight =
					next.needsStart &&
					lastStatus !== undefined &&
					lastStatus !== "completed" &&
					lastStatus !== "verifying";
				if (next.status !== undefined) lastStatus = next.status;
				if (lostMidFlight && !restarting) {
					restarting = true;
					void cat.methods
						.startDownload(identity)
						.catch((error: unknown) => finish(() => reject(error)))
						.finally(() => {
							restarting = false;
						});
				}
				if (next.progress !== lastProgress) {
					lastProgress = next.progress;
					armWatchdog();
				}
			};
			if (signal) {
				const onAbort = () =>
					finish(() => reject(signal.reason ?? new DOMException("Aborted", "AbortError")));
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener("abort", onAbort, { once: true });
				cleanups.push(() => signal.removeEventListener("abort", onAbort));
			}
			const stopCatalogs = cat.subscribe(evaluate);
			cleanups.push(stopCatalogs);
			const lm = localModels();
			if (lm) cleanups.push(lm.subscribe(evaluate));
			const km = kiloModels();
			if (km) cleanups.push(km.subscribe(evaluate));
			armWatchdog();
			evaluate();
		});
	}

	return {
		State: (props) =>
			createElement(LocalModelSourceState, { ...props, catalogMetaRef: catalogMetaRef }),
		start: async () => {
			await methods().connect(undefined);
		},
		selectCatalogQuantization: async (catalogModelId, quantizationId, context) => {
			const decoded = decodeCatalogEntryId(catalogModelId);
			if (!decoded) throw new Error(`Invalid catalog model id: ${catalogModelId}`);
			const identity: ModelDownloadIdentity = {
				source: decoded.source,
				modelId: decoded.modelId,
				quantizationId,
			};
			const meta = catalogMetaRef.current.get(catalogModelId);
			const quantLabel = meta?.quantLabels.get(quantizationId) ?? quantizationId;
			const label = meta ? `${meta.name} (${quantLabel})` : `${decoded.modelId} (${quantLabel})`;
			const defaultSource = catalogs()?.getState().catalogs[0]?.source;
			const alreadyInstalled = findMatchingInstalledModel(
				localModels()?.getState().models ?? [],
				identity,
				defaultSource,
			);
			if (!alreadyInstalled) {
				const startedAt = Date.now();
				await catalogMethods().startDownload({
					...identity,
					...(context.chatId ? { chatId: context.chatId } : {}),
					label,
					...(meta?.sourceTitle ? { sourceTitle: meta.sourceTitle } : {}),
					...(meta?.sourceIcon ? { sourceIcon: meta.sourceIcon } : {}),
					startedAt,
				});
				tracker.recordSelection(identity, label, context, defaultSource, {
					...(meta?.sourceTitle ? { sourceTitle: meta.sourceTitle } : {}),
					...(meta?.sourceIcon ? { sourceIcon: meta.sourceIcon } : {}),
					startedAt,
				});
			}
			return { modelId: pendingCatalogModelId(identity) };
		},
		prepare: async (modelId, options) => {
			const pendingIdentity = parsePendingCatalogModelId(modelId);
			if (!pendingIdentity) {
				options?.signal?.throwIfAborted();
				await methods().prepare({ modelId });
				return;
			}
			const resolvedId = await waitForDownloadAndRegistration(pendingIdentity, options?.signal);
			options?.signal?.throwIfAborted();
			await methods().prepare({ modelId: resolvedId });
			return { modelId: resolvedId };
		},
		openModelSettings: async (modelId) => {
			const handle = navigation();
			if (!handle) throw new Error("Settings are unavailable.");
			await handle.methods.openSettings({
				section: LOCAL_MODEL_SERVER_SETTINGS_SECTION,
				setting: codingToolsSettingKey(modelId),
			});
		},
	};
}
