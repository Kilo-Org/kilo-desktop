import { CheckIcon, DownloadIcon, RefreshCwIcon, XIcon } from "lucide-react";

import {
	quantizationDownloadBytes,
	type ModelDownload,
	type RecommendedModel,
} from "@kilo-desktop/plugin-local-inference/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Progress } from "@kilo-desktop/ui/components/progress";
import { ModelFitIndicator } from "@kilo-desktop/ui/components/model-fit-indicator";
import { getPublisherDisplayName } from "@kilo-desktop/ui/components/model-publisher-icon";
import { Skeleton, SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { PublisherLogoTile } from "./PublisherLogoTile";
import type { ModelInstall } from "./use-model-install";

const gigabytes = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const formatGigabytes = (bytes: number) => gigabytes.format(bytes / 1024 ** 3);

// The catalog's card surface, so the model looks the same here as where it is listed.
const CARD = "border-border bg-card flex flex-col overflow-hidden rounded-2xl border";
const FOOTER = "border-border bg-foreground/3 border-t px-4 py-3";

function downloadBytes({ model, quantizationId }: RecommendedModel): number | null {
	const quantization = model.quantizations.find((entry) => entry.id === quantizationId);
	return quantization ? quantizationDownloadBytes(quantization) : null;
}

export function RecommendedModelCard({
	recommended,
	install,
}: {
	readonly recommended: RecommendedModel;
	readonly install: ModelInstall;
}) {
	const { model } = recommended;
	const { state } = install;
	return (
		<div data-qa-id="onboarding-nvidia-model" data-model-id={model.id} className={CARD}>
			<div className="flex flex-col gap-3 p-4">
				<div className="flex items-center gap-3">
					<PublisherLogoTile publisher={model.publisher} />
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="truncate text-sm leading-tight font-semibold">{model.name}</span>
						<span
							className="text-muted-foreground truncate text-xs leading-tight"
							data-qa-id="onboarding-nvidia-publisher"
						>
							{getPublisherDisplayName(model.publisher)}
						</span>
					</div>
					<InstallAction install={install} />
				</div>
				<p className="text-muted-foreground line-clamp-3 text-sm">{model.description}</p>
				{state.status === "idle" && state.error ? <FieldError>{state.error}</FieldError> : null}
			</div>
			<div className={FOOTER}>
				{state.status === "downloading" ? (
					<DownloadProgress
						name={model.name}
						download={state.download}
						error={state.error}
						onCancel={install.cancel}
					/>
				) : (
					<ModelFacts recommended={recommended} />
				)}
			</div>
		</div>
	);
}

function ModelFacts({ recommended }: { readonly recommended: RecommendedModel }) {
	const { fit, fitLabel, tokensPerSecond } = recommended;
	const bytes = downloadBytes(recommended);
	return (
		<div className="text-muted-foreground flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs tabular-nums">
			<ModelFitIndicator kind={fit} label={fitLabel} className="text-foreground" />
			{tokensPerSecond ? (
				<span>
					<span className="text-foreground font-medium">
						~{tokensPerSecond.min}–{tokensPerSecond.max}
					</span>{" "}
					tokens/sec
				</span>
			) : null}
			{bytes === null ? null : (
				<span>
					<span className="text-foreground font-medium">{formatGigabytes(bytes)} GB</span> download
				</span>
			)}
		</div>
	);
}

function InstallAction({ install }: { readonly install: ModelInstall }) {
	const { state } = install;
	switch (state.status) {
		case "installed":
			return (
				<span
					role="status"
					data-qa-id="onboarding-nvidia-installed"
					className="text-success inline-flex h-8 shrink-0 items-center gap-1.5 text-xs font-medium"
				>
					<CheckIcon className="size-3.5" aria-hidden="true" />
					Installed
				</span>
			);
		case "downloading":
			return null;
		case "starting":
			return (
				<Button type="button" disabled data-qa-id="onboarding-nvidia-install">
					<Spinner data-icon="inline-start" aria-hidden="true" />
					Starting…
				</Button>
			);
		case "idle":
			return (
				<Button type="button" onClick={install.install} data-qa-id="onboarding-nvidia-install">
					{state.error ? (
						<RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
					) : (
						<DownloadIcon data-icon="inline-start" aria-hidden="true" />
					)}
					{state.error ? "Try again" : "Install"}
				</Button>
			);
	}
}

const PROGRESS_LABELS = {
	downloading: "Downloading",
	verifying: "Verifying",
	cancelling: "Cancelling",
} as const;

function DownloadProgress({
	name,
	download,
	error,
	onCancel,
}: {
	readonly name: string;
	readonly download: ModelDownload;
	readonly error: string | null;
	readonly onCancel: () => void;
}) {
	const cancelling = download.status === "cancelling";
	const label = PROGRESS_LABELS[download.status as keyof typeof PROGRESS_LABELS];
	return (
		<div data-qa-id="onboarding-nvidia-progress" className="flex flex-col gap-2">
			<div className="flex h-7 items-center gap-2 text-sm">
				<span className="font-medium">{label}</span>
				<span className="text-muted-foreground tabular-nums">
					{formatGigabytes(download.transferredBytes)} of {formatGigabytes(download.totalBytes)} GB
				</span>
				<span className="text-muted-foreground ml-auto tabular-nums">{download.percentage}%</span>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					className="-mr-1.5"
					disabled={cancelling}
					onClick={onCancel}
					aria-label={`Cancel ${name} download`}
					data-qa-id="onboarding-nvidia-cancel"
				>
					<XIcon aria-hidden="true" />
				</Button>
			</div>
			<Progress value={download.percentage} aria-label={`${name} download progress`} />
			{error ? <FieldError>{error}</FieldError> : null}
			<p className="text-muted-foreground pt-1 text-xs">
				The model will download in the background. Track it in Settings → Local Model Server.
			</p>
		</div>
	);
}

export function RecommendedModelSkeleton() {
	return (
		<div
			role="status"
			aria-busy="true"
			aria-label="Finding the best model for your GPU"
			data-qa-id="onboarding-nvidia-loading"
			className={CARD}
		>
			<div className="flex flex-col gap-3 p-4">
				<div className="flex items-center gap-3">
					<Skeleton className="size-8 shrink-0 rounded-lg" />
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm leading-tight">
							<SkeletonText className="w-40" />
						</span>
						<span className="text-xs leading-tight">
							<SkeletonText className="w-16" />
						</span>
					</div>
					<Skeleton className="h-8 w-20 shrink-0 rounded-lg" />
				</div>
				<p className="text-sm">
					<SkeletonText className="w-full" />
				</p>
			</div>
			<div className={FOOTER}>
				<span className="text-xs">
					<SkeletonText className="w-56" />
				</span>
			</div>
		</div>
	);
}

export function RecommendedModelError({
	message,
	retrying,
	onRetry,
}: {
	readonly message: string;
	readonly retrying: boolean;
	readonly onRetry: () => void;
}) {
	return (
		<div data-qa-id="onboarding-nvidia-error" className={cn(CARD, "gap-4 p-4")}>
			<div className="flex flex-col gap-1">
				<span className="text-sm font-medium">Could not load NVIDIA’s models</span>
				<span className="text-muted-foreground text-sm">{message}</span>
			</div>
			<Button
				type="button"
				variant="secondary"
				className="w-fit"
				disabled={retrying}
				onClick={onRetry}
				data-qa-id="onboarding-nvidia-retry"
			>
				<RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
				{retrying ? "Retrying…" : "Try again"}
			</Button>
		</div>
	);
}

export function NoRecommendedModel() {
	return (
		<div data-qa-id="onboarding-nvidia-none" className={cn(CARD, "p-4")}>
			<span className="text-muted-foreground text-sm">
				None of NVIDIA’s coding models fit in this machine’s memory. You can add another model later
				in Settings → Local Model Server.
			</span>
		</div>
	);
}
