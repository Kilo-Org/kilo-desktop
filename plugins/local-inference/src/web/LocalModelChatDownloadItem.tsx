import { BanIcon, CircleAlertIcon, CircleCheckIcon, XIcon } from "lucide-react";
import { useSyncExternalStore, type FC } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Composer,
	type TranscriptItemStateProps,
	type TranscriptTimelineEntry,
} from "@kilo-desktop/plugin-chat/contracts";
import { Models, modelKey } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import {
	LOCAL_AI_PROVIDER_ID,
	ModelCatalogs,
	matchesDownloadIdentity,
	type ChatDownloadRecord,
	type LocalModel,
} from "../contracts/index";
import { useLocalModelsState, useModelCatalogsState } from "./local-inference";
import { formatFileSize } from "./models/model-format";
import { pendingCatalogModelId, type PickerDownloadTracker } from "./PickerDownloadTracker";

const EMPTY_TIMELINE: readonly TranscriptTimelineEntry[] = [];

function resolveInstalledId(
	record: ChatDownloadRecord,
	installed: readonly LocalModel[],
	defaultSource: string | undefined,
): string | undefined {
	if (record.localModelId) return record.localModelId;
	return installed.find(
		(model) =>
			model.available &&
			model.catalog !== undefined &&
			matchesDownloadIdentity(record, model.catalog, defaultSource),
	)?.id;
}

function ChatDownloadCard({
	record,
	registeredInKilo,
	modelOnDisk,
	activeModelMatches,
	onCancel,
	onUseModel,
}: {
	readonly record: ChatDownloadRecord;
	readonly registeredInKilo: boolean;
	readonly modelOnDisk: boolean;
	readonly activeModelMatches: boolean;
	readonly onCancel: () => void;
	readonly onUseModel: (() => void) | undefined;
}) {
	const iconId = record.sourceIcon ?? record.sourceTitle ?? LOCAL_AI_PROVIDER_ID;
	const waitingForKiloRegistration =
		record.status === "completed" && !registeredInKilo && modelOnDisk;
	const effectiveCompleted = record.status === "completed" && !waitingForKiloRegistration;
	const effectiveStatus = waitingForKiloRegistration ? "verifying" : record.status;

	const headerText = (() => {
		if (effectiveCompleted) {
			return `Download completed · ${record.label}`;
		}
		if (effectiveStatus === "cancelled") {
			return `Download canceled · ${record.label}`;
		}
		if (effectiveStatus === "failed") {
			return `Download failed · ${record.label}`;
		}
		if (effectiveStatus === "cancelling") {
			return `Cancelling ${record.label}…`;
		}
		if (record.status === "completed") {
			return `Preparing ${record.label}…`;
		}
		if (effectiveStatus === "verifying") {
			return `Verifying ${record.label}…`;
		}
		const bytesLabel = record.totalBytes
			? ` (${formatFileSize(record.transferredBytes)} / ${formatFileSize(record.totalBytes)})`
			: "";
		return `Downloading ${record.label} · ${record.percentage}%${bytesLabel}`;
	})();

	const isActive =
		effectiveStatus === "downloading" ||
		effectiveStatus === "verifying" ||
		effectiveStatus === "cancelling";

	return (
		<div
			data-qa-id={`local-model-chat-download-${effectiveCompleted ? "completed" : effectiveStatus}`}
			className="border-border-subtle bg-muted/30 flex flex-col gap-2 rounded-xl border px-3.5 py-2.5 text-xs"
		>
			<div className="flex items-center gap-2">
				<span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5">
					<ProviderIcon
						provider={iconId}
						variant="color"
						size={14}
						fallbackLabel={record.sourceTitle ?? "Local"}
					/>
				</span>
				{isActive ? (
					<Spinner className="text-muted-foreground size-3.5 shrink-0" />
				) : effectiveCompleted ? (
					<CircleCheckIcon className="size-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
				) : effectiveStatus === "cancelled" ? (
					<BanIcon className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
				) : (
					<CircleAlertIcon className="text-destructive size-3.5 shrink-0" aria-hidden="true" />
				)}
				<span
					data-qa-id="local-model-chat-download-text"
					className="text-foreground min-w-0 flex-1 truncate font-medium"
					aria-live={effectiveStatus === "downloading" ? "off" : "polite"}
				>
					{headerText}
				</span>
				{isActive && record.status !== "completed" && effectiveStatus !== "cancelling" ? (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={`Cancel download of ${record.label}`}
						data-qa-id="local-model-chat-download-cancel"
						onClick={onCancel}
					>
						<XIcon className="size-3.5" aria-hidden="true" />
					</Button>
				) : null}
				{effectiveCompleted && !activeModelMatches && onUseModel ? (
					<Button
						type="button"
						variant="outline"
						size="xs"
						data-qa-id="local-model-chat-download-use"
						onClick={onUseModel}
					>
						Use model
					</Button>
				) : null}
			</div>
			{effectiveStatus === "downloading" ? (
				<div
					role="progressbar"
					aria-label={`Downloading ${record.label}`}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={record.percentage}
					className="bg-foreground/10 h-1 w-full overflow-hidden rounded-full"
				>
					<div
						aria-hidden="true"
						className="bg-primary h-full transition-[width]"
						style={{ width: `${Math.max(2, record.percentage)}%` }}
					/>
				</div>
			) : null}
			{effectiveStatus === "failed" && record.error ? (
				<p className="text-muted-foreground text-[11px]">{record.error}</p>
			) : null}
		</div>
	);
}

function LocalModelChatDownloadItems({
	context,
	children,
	tracker,
}: TranscriptItemStateProps & { readonly tracker: PickerDownloadTracker }) {
	const snapshot = useSyncExternalStore(
		tracker.subscribe,
		tracker.getSnapshot,
		tracker.getSnapshot,
	);
	const catalogHandle = useDomainObject(ModelCatalogs);
	const composer = useDomainObject(Composer);
	const activeModel = useDomainObjectState(Composer, (state) => state.activeModel);
	const kiloModels = useDomainObject(Models);
	const kiloModelsMap = useDomainObjectState(Models, (state) => state.models);
	const installedModels = useLocalModelsState((state) => state.models) ?? [];
	const chatDownloads = useModelCatalogsState((state) => state.chatDownloads) ?? [];
	const liveDownloads = useModelCatalogsState((state) => state.downloads) ?? [];
	const defaultSource = useModelCatalogsState((state) => state.catalogs[0]?.source) ?? undefined;

	if (!context.chatId) {
		return children(EMPTY_TIMELINE);
	}

	const persistedForChat = chatDownloads.filter((record) => record.chatId === context.chatId);
	const records: ChatDownloadRecord[] = [...persistedForChat];

	// Include any tracked origin download whose `attachDownloadToChat` IPC is still in flight.
	for (const tracked of snapshot.values()) {
		if (tracked.origin.kind !== "chat" || tracked.origin.chatId !== context.chatId) continue;
		const alreadyPersisted = records.some((record) =>
			matchesDownloadIdentity(tracked.identity, record, defaultSource),
		);
		if (alreadyPersisted) continue;
		const live = liveDownloads.find((download) =>
			matchesDownloadIdentity(tracked.identity, download, defaultSource),
		);
		records.push({
			id: `pending:${tracked.key}`,
			chatId: context.chatId,
			...(tracked.identity.source ? { source: tracked.identity.source } : {}),
			...(tracked.sourceTitle ? { sourceTitle: tracked.sourceTitle } : {}),
			...(tracked.sourceIcon ? { sourceIcon: tracked.sourceIcon } : {}),
			modelId: tracked.identity.modelId,
			quantizationId: tracked.identity.quantizationId,
			label: tracked.label,
			startedAt: tracked.startedAt,
			status: live?.status ?? "downloading",
			percentage: live?.percentage ?? 0,
			transferredBytes: live?.transferredBytes ?? 0,
			...(live?.totalBytes ? { totalBytes: live.totalBytes } : {}),
			...(live?.localModelId ? { localModelId: live.localModelId } : {}),
			...(live?.error ? { error: live.error } : {}),
		});
	}

	if (records.length === 0) {
		return children(EMPTY_TIMELINE);
	}

	const entries: TranscriptTimelineEntry[] = records.map((record) => {
		const localModelId = resolveInstalledId(record, installedModels, defaultSource);
		const modelOnDisk = Boolean(
			localModelId && installedModels.some((model) => model.id === localModelId && model.available),
		);
		const registeredInKilo =
			record.status === "completed" &&
			Boolean(localModelId) &&
			(!kiloModels ||
				Boolean(
					kiloModelsMap?.[modelKey({ aiProviderId: LOCAL_AI_PROVIDER_ID, modelId: localModelId! })],
				));
		const pendingId = pendingCatalogModelId({
			...(record.source ? { source: record.source } : {}),
			modelId: record.modelId,
			quantizationId: record.quantizationId,
		});
		const activeModelMatches =
			activeModel?.aiProviderId === LOCAL_AI_PROVIDER_ID &&
			(activeModel.modelId === localModelId || activeModel.modelId === pendingId);

		return {
			id: record.id,
			createdAt: record.startedAt,
			node: (
				<ChatDownloadCard
					record={record}
					registeredInKilo={registeredInKilo}
					modelOnDisk={modelOnDisk}
					activeModelMatches={activeModelMatches}
					onCancel={() => {
						void catalogHandle?.methods
							.cancelDownload({
								...(record.source ? { source: record.source } : {}),
								modelId: record.modelId,
								quantizationId: record.quantizationId,
							})
							.catch(() => undefined);
					}}
					onUseModel={
						composer && localModelId
							? () => {
									void composer.methods
										.selectModel({
											model: {
												aiProviderId: LOCAL_AI_PROVIDER_ID,
												modelId: localModelId,
											},
										})
										.catch(() => undefined);
								}
							: undefined
					}
				/>
			),
		};
	});

	return children(entries);
}

export function createLocalModelChatDownloadItem(
	tracker: PickerDownloadTracker,
): FC<TranscriptItemStateProps> {
	return (props) => <LocalModelChatDownloadItems {...props} tracker={tracker} />;
}
