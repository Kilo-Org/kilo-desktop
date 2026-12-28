import { LibraryIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { ModelPublisherIcon } from "@kilo-desktop/ui/components/model-publisher-icon";
import { Button } from "@kilo-desktop/ui/components/button";
import { Progress } from "@kilo-desktop/ui/components/progress";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";

import type { ModelDownload } from "../../contracts/index";
import type { DownloadIdentity } from "../catalog/catalog-downloads";
import { formatFileSize } from "./model-format";

export interface ModelDownloadActions {
	readonly onCancelDownload: (identity: DownloadIdentity) => Promise<unknown>;
	readonly onRetryDownload: (identity: DownloadIdentity) => Promise<unknown>;
}

function downloadIdentity(download: ModelDownload): DownloadIdentity {
	return {
		...(download.source === undefined ? {} : { source: download.source }),
		modelId: download.modelId,
		quantizationId: download.quantizationId,
	};
}

function downloadSummary(download: ModelDownload): string {
	const details = [download.quantization, formatFileSize(download.totalBytes)].filter(Boolean);
	switch (download.status) {
		case "failed":
			return download.error ?? "The model could not be downloaded.";
		case "cancelling":
			return ["Cancelling", ...details].join(" · ");
		case "verifying":
			return [`Verifying ${download.percentage}%`, ...details].join(" · ");
		default:
			return [`Downloading ${download.percentage}%`, ...details].join(" · ");
	}
}

/** A catalog model on its way into the installed models: its progress, or why it failed. */
export function ModelDownloadRow({
	download,
	onCancelDownload,
	onRetryDownload,
}: ModelDownloadActions & { readonly download: ModelDownload }) {
	const [requesting, setRequesting] = useState(false);
	const name = download.name ?? download.modelId;
	const accessibleName = download.quantization ? `${name} (${download.quantization})` : name;
	const failed = download.status === "failed";
	const cancelling = download.status === "cancelling";
	const request = async (
		action: (identity: DownloadIdentity) => Promise<unknown>,
		errorTitle: string,
	) => {
		setRequesting(true);
		try {
			await action(downloadIdentity(download));
		} catch (error) {
			toast.error(errorTitle, {
				description: error instanceof Error ? error.message : String(error),
			});
		}
		setRequesting(false);
	};

	return (
		<SummaryCard.Row
			data-qa-id={`local-model-download-${download.quantizationId}`}
			data-status={download.status}
		>
			<SummaryCard.Icon>
				{download.publisher ? (
					<ModelPublisherIcon publisher={download.publisher} size="lg" />
				) : (
					<LibraryIcon className="text-muted-foreground" aria-hidden="true" />
				)}
			</SummaryCard.Icon>
			<SummaryCard.Content>
				<SummaryCard.Title>
					<span className="truncate">{name}</span>
				</SummaryCard.Title>
				<SummaryCard.Description
					className={failed ? "text-destructive line-clamp-2" : "tabular-nums"}
				>
					{downloadSummary(download)}
				</SummaryCard.Description>
				{failed ? null : (
					<Progress
						value={download.percentage}
						aria-label={`${accessibleName} download progress`}
						className="pt-1.5"
					/>
				)}
			</SummaryCard.Content>
			<SummaryCard.Actions>
				{failed ? (
					<Button
						type="button"
						variant="secondary"
						size="sm"
						disabled={requesting}
						aria-label={`Try downloading ${accessibleName} again`}
						data-qa-id={`local-model-download-retry-${download.quantizationId}`}
						onClick={() => void request(onRetryDownload, `Could not download ${name}`)}
					>
						<RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
						Try again
					</Button>
				) : (
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						disabled={requesting || cancelling}
						aria-label={
							cancelling
								? `Cancelling ${accessibleName} download`
								: `Cancel ${accessibleName} download`
						}
						data-qa-id={`local-model-download-cancel-${download.quantizationId}`}
						onClick={() => void request(onCancelDownload, `Could not cancel ${name}`)}
					>
						{cancelling ? <Spinner aria-hidden="true" /> : <XIcon aria-hidden="true" />}
					</Button>
				)}
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}
