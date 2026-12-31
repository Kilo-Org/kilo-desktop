import { useLayoutEffect, useSyncExternalStore, type FC } from "react";
import { XIcon } from "lucide-react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import {
	Composer,
	COMPOSER_BANNER_ROW_CLASS,
	COMPOSER_BANNER_SHELF_CLASS,
	type ComposerContext,
} from "@kilo-desktop/plugin-chat/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { ModelCatalogs, matchesDownloadIdentity, type ModelDownload } from "../contracts/index";
import { formatFileSize } from "./models/model-format";
import {
	getTrackedDownload,
	matchesTrackedContext,
	type PickerDownloadTracker,
} from "./PickerDownloadTracker";
import { useModelCatalogsState } from "./local-inference";

function isActiveDownload(download: ModelDownload): boolean {
	return download.status === "downloading" || download.status === "verifying";
}

function progressSummary(download: ModelDownload, label: string): string {
	if (download.status === "verifying") {
		return `Verifying ${label}…`;
	}
	return `Downloading ${label} · ${download.percentage}% (${formatFileSize(download.transferredBytes)} / ${formatFileSize(download.totalBytes)})`;
}

function LocalModelDownloadBanner({
	context,
	tracker,
}: {
	readonly context: ComposerContext;
	readonly tracker: PickerDownloadTracker;
}) {
	const snapshot = useSyncExternalStore(
		tracker.subscribe,
		tracker.getSnapshot,
		tracker.getSnapshot,
	);
	const composer = useDomainObject(Composer);
	const catalogHandle = useDomainObject(ModelCatalogs);
	useLayoutEffect(() => {
		const stop = composer?.on("draft-chat-created", (event) => {
			const upgraded = tracker.upgradeDraftOrigin(event);
			for (const entry of upgraded) {
				void catalogHandle?.methods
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
	}, [composer, catalogHandle, tracker]);
	const defaultSource = useModelCatalogsState((state) => state.catalogs[0]?.source);
	const downloads = useModelCatalogsState((state) => state.downloads);
	const chatDownloads = useModelCatalogsState((state) => state.chatDownloads);
	if (!downloads || downloads.length === 0) return null;

	const matching = downloads.filter(
		(download) =>
			isActiveDownload(download) &&
			(matchesTrackedContext(snapshot, download, context, defaultSource ?? undefined) ||
				(context.chatId !== null &&
					(chatDownloads ?? []).some(
						(record) =>
							record.chatId === context.chatId &&
							(record.status === "downloading" ||
								record.status === "verifying" ||
								record.status === "cancelling") &&
							matchesDownloadIdentity(download, record, defaultSource ?? undefined),
					))),
	);
	const primary = matching[0];
	if (!primary) return null;

	const tracked = getTrackedDownload(snapshot, primary, defaultSource ?? undefined);
	const persisted =
		context.chatId !== null
			? (chatDownloads ?? []).find(
					(record) =>
						record.chatId === context.chatId &&
						matchesDownloadIdentity(primary, record, defaultSource ?? undefined),
				)
			: undefined;
	const label =
		tracked?.label ?? persisted?.label ?? `${primary.modelId} (${primary.quantizationId})`;
	const extraCount = matching.length - 1;

	return (
		<div className={COMPOSER_BANNER_SHELF_CLASS} data-qa-id="local-model-download-banner">
			<div className={COMPOSER_BANNER_ROW_CLASS}>
				<Spinner className="size-3.5 shrink-0" />
				<span className="min-w-0 flex-1 truncate">
					{progressSummary(primary, label)}
					{extraCount > 0 ? ` (+${extraCount} more)` : ""}
				</span>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label={`Cancel download of ${label}`}
					data-qa-id="local-model-download-banner-cancel"
					onClick={() => {
						void catalogHandle?.methods
							.cancelDownload({
								...(primary.source ? { source: primary.source } : {}),
								modelId: primary.modelId,
								quantizationId: primary.quantizationId,
							})
							.catch(() => undefined);
					}}
				>
					<XIcon className="size-3.5" aria-hidden="true" />
				</Button>
			</div>
		</div>
	);
}

export function createLocalModelDownloadBanner(
	tracker: PickerDownloadTracker,
): FC<ComposerContext> {
	return (context) => <LocalModelDownloadBanner context={context} tracker={tracker} />;
}
