import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type FC } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Composer } from "@kilo-desktop/plugin-chat/contracts";
import { Models, modelKey } from "@kilo-desktop/plugin-core/contracts";
import { toast } from "@kilo-desktop/ui/components/sonner";

import {
	LOCAL_AI_PROVIDER_ID,
	ModelServer,
	type LocalModel,
	type ModelDownload,
} from "../contracts/index";
import { modelDisplayName } from "./models/model-format";
import { LOCAL_MODEL_LOADING_TITLE } from "./local-model-loading-copy";
import { useLocalModelsState, useModelServerState } from "./local-inference";
import {
	getTrackedDownload,
	pendingCatalogModelId,
	PickerDownloadTracker,
} from "./PickerDownloadTracker";

const TOAST_ID = "local-model-loading";
const FALLBACK_TRACKER = new PickerDownloadTracker();

function resolveCompletedModelId(
	download: ModelDownload,
	models: readonly LocalModel[],
	defaultSource: string | undefined,
): string | undefined {
	if (download.localModelId) return download.localModelId;
	const targetSource = download.source ?? defaultSource;
	return models.find(
		(model) =>
			model.available &&
			model.catalog?.modelId === download.modelId &&
			model.catalog?.quantizationId === download.quantizationId &&
			(model.catalog.source ?? defaultSource) === targetSource,
	)?.id;
}

function LocalModelToastView({ tracker }: { readonly tracker: PickerDownloadTracker }) {
	const snapshot = useSyncExternalStore(
		tracker.subscribe,
		tracker.getSnapshot,
		tracker.getSnapshot,
	);
	const composer = useDomainObject(Composer);
	const server = useDomainObject(ModelServer);
	const kiloModels = useDomainObject(Models);
	const kiloModelsMap = useDomainObjectState(Models, (state) => state.models);
	const models = useLocalModelsState((state) => state.models);
	const downloads = useModelServerState((state) => state.downloads);
	const defaultSource = useModelServerState((state) => state.catalogs[0]?.source) ?? undefined;

	useLayoutEffect(() => {
		const stop = composer?.on("draft-chat-created", (event) => {
			const upgraded = tracker.upgradeDraftOrigin(event);
			for (const entry of upgraded) {
				void server?.methods
					.attachDownloadToChat({
						...(entry.identity.source ? { source: entry.identity.source } : {}),
						chatId: event.chatId,
						modelId: entry.identity.modelId,
						quantizationId: entry.identity.quantizationId,
						label: entry.label,
						...(entry.sourceTitle ? { sourceTitle: entry.sourceTitle } : {}),
						...(entry.sourceIcon ? { sourceIcon: entry.sourceIcon } : {}),
						startedAt: entry.startedAt,
					})
					.catch(() => undefined);
			}
		});
		return () => {
			stop?.();
		};
	}, [composer, server, tracker]);

	useEffect(() => {
		if (!downloads || downloads.length === 0) return;
		for (const download of downloads) {
			const tracked = getTrackedDownload(snapshot, download, defaultSource);
			if (!tracked) continue;

			if (download.status === "completed" && tracked.notifiedStatus !== "completed") {
				const localModelId = resolveCompletedModelId(download, models ?? [], defaultSource);
				if (!localModelId) continue;
				if (kiloModels) {
					const key = modelKey({ aiProviderId: LOCAL_AI_PROVIDER_ID, modelId: localModelId });
					if (!kiloModelsMap?.[key]) continue;
				}
				tracker.markNotified(download, "completed", defaultSource);

				const composerState = composer?.getState();
				const pendingId = pendingCatalogModelId(tracked.identity);
				const waiting = composerState?.waitingOnModel;
				if (
					waiting?.aiProviderId === LOCAL_AI_PROVIDER_ID &&
					(waiting.modelId === localModelId || waiting.modelId === pendingId)
				) {
					continue;
				}

				const active = composerState?.activeModel;
				const alreadySelected =
					active?.aiProviderId === LOCAL_AI_PROVIDER_ID &&
					(active.modelId === localModelId || active.modelId === pendingId);
				if (alreadySelected) {
					if (active?.modelId === pendingId) {
						void composer?.methods
							.selectModel({
								model: { aiProviderId: LOCAL_AI_PROVIDER_ID, modelId: localModelId },
							})
							.catch(() => undefined);
					}
					toast.success(`${tracked.label} is ready to use`);
					continue;
				}

				toast.success(`${tracked.label} is ready to use`, {
					...(composer
						? {
								action: {
									label: "Switch model",
									onClick: () => {
										void composer.methods
											.selectModel({
												model: {
													aiProviderId: LOCAL_AI_PROVIDER_ID,
													modelId: localModelId,
												},
											})
											.catch(() => undefined);
									},
								},
							}
						: {}),
				});
			} else if (download.status === "failed" && tracked.notifiedStatus !== "failed") {
				const waiting = composer?.getState().waitingOnModel;
				const pendingId = pendingCatalogModelId(tracked.identity);
				tracker.markNotified(download, "failed", defaultSource);
				if (waiting?.aiProviderId === LOCAL_AI_PROVIDER_ID && waiting.modelId === pendingId) {
					continue;
				}
				toast.error(`Could not download ${tracked.label}`, {
					...(download.error ? { description: download.error } : {}),
				});
			}
		}
	}, [composer, defaultSource, downloads, kiloModels, kiloModelsMap, models, snapshot, tracker]);

	const loadingModelId = useModelServerState(({ status }) =>
		status.status === "loading-model" ? status.modelId : null,
	);
	const loading =
		useLocalModelsState(({ models: installed }) =>
			loadingModelId === null
				? null
				: (installed.find((model) => model.id === loadingModelId) ?? loadingModelId),
		) ?? loadingModelId;
	const subtitle =
		loading === null ? null : typeof loading === "string" ? loading : modelDisplayName(loading);
	const [dismissed, setDismissed] = useState(false);
	if (subtitle === null && dismissed) setDismissed(false);

	useEffect(() => {
		if (subtitle === null || dismissed) {
			toast.dismiss(TOAST_ID);
			return;
		}
		toast.loading(LOCAL_MODEL_LOADING_TITLE, {
			id: TOAST_ID,
			description: subtitle,
			duration: Number.POSITIVE_INFINITY,
			closeButton: true,
			onDismiss: () => setDismissed(true),
		});
	}, [dismissed, subtitle]);

	useEffect(() => () => void toast.dismiss(TOAST_ID), []);

	return null;
}

export function createLocalModelLoadingToast(tracker: PickerDownloadTracker): FC {
	return () => <LocalModelToastView tracker={tracker} />;
}

/**
 * Origin's "Loading model..." toast while a local model loads for a prompt,
 * plus background download completion notifications, shown in every window.
 */
export function LocalModelLoadingToast() {
	return <LocalModelToastView tracker={FALLBACK_TRACKER} />;
}
