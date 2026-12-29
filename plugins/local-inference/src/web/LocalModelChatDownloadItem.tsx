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
	ModelServer,
	type ChatDownloadRecord,
	type LocalModel,
} from "../contracts/index";
import { useLocalModelsState, useModelServerState } from "./local-inference";
import { formatFileSize } from "./models/model-format";
import { pendingCatalogModelId, type PickerDownloadTracker } from "./PickerDownloadTracker";

const EMPTY_TIMELINE: readonly TranscriptTimelineEntry[] = [];

function resolveInstalledId(
	record: ChatDownloadRecord,
	installed: readonly LocalModel[],
	defaultSource: string | undefined,
): string | undefined {
	if (record.localModelId) return record.localModelId;
	const targetSource = record.source ?? defaultSource;
	return installed.find(
		(model) =>
			model.available &&
			model.catalog?.modelId === record.modelId &&
			model.catalog?.quantizationId === record.quantizationId &&
			(model.catalog.source ?? defaultSource) === targetSource,
	)?.id;
}

function ChatDownloadCard({
	record,
	registeredInKilo,
	activeModelMatches,
	onCancel,
	onUseModel,
}: {
	readonly record: ChatDownloadRecord;
	readonly registeredInKilo: boolean;
	readonly activeModelMatches: boolean;
	readonly onCancel: () => void;
	readonly onUseModel: (() => void) | undefined;
}) {
	const iconId = record.sourceIcon ?? record.sourceTitle ?? LOCAL_AI_PROVIDER_ID;
	const effectiveCompleted = record.status === "completed" && registeredInKilo;
	const effectiveStatus =
		record.status === "completed" && !registeredInKilo ? "verifying" : record.status;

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

	const isActive = effectiveStatus === "downloading" || effectiveStatus === "verifying";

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
				>
					{headerText}
				</span>
				{isActive && record.status !== "completed" ? (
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
				<div className="bg-foreground/10 h-1 w-full overflow-hidden rounded-full">
					<div
						className="bg-primary h-full transition-all"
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
	const server = useDomainObject(ModelServer);
	const composer = useDomainObject(Composer);
	const activeModel = useDomainObjectState(Composer, (state) => state.activeModel);
	const kiloModels = useDomainObject(Models);
	const kiloModelsMap = useDomainObjectState(Models, (state) => state.models);
	const installedModels = useLocalModelsState((state) => state.models) ?? [];
	const chatDownloads = useModelServerState((state) => state.chatDownloads) ?? [];
	const liveDownloads = useModelServerState((state) => state.downloads) ?? [];
	const defaultSource = useModelServerState((state) => state.catalogs[0]?.source) ?? undefined;

	if (!context.chatId) {
		return children(EMPTY_TIMELINE);
	}

	const persistedForChat = chatDownloads.filter((record) => record.chatId === context.chatId);
	const records: ChatDownloadRecord[] = [...persistedForChat];

	// Include any tracked origin download whose `attachDownloadToChat` IPC is still in flight.
	for (const tracked of snapshot.values()) {
		if (tracked.origin.kind !== "chat" || tracked.origin.chatId !== context.chatId) continue;
		const alreadyPersisted = records.some(
			(record) =>
				record.modelId === tracked.identity.modelId &&
				record.quantizationId === tracked.identity.quantizationId &&
				(record.source ?? defaultSource) === (tracked.identity.source ?? defaultSource),
		);
		if (alreadyPersisted) continue;
		const live = liveDownloads.find(
			(download) =>
				download.modelId === tracked.identity.modelId &&
				download.quantizationId === tracked.identity.quantizationId &&
				(download.source ?? defaultSource) === (tracked.identity.source ?? defaultSource),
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
					activeModelMatches={activeModelMatches}
					onCancel={() => {
						void server?.methods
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
