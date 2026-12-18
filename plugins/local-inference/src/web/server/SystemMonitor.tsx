import { Skeleton } from "@kilo-desktop/ui/components/skeleton";
import { SUMMARY_CARD_FILL } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { LocalInferenceUsage } from "../../contracts/index";

const GIBIBYTE = 1024 ** 3;
const MEBIBYTE = 1024 ** 2;

function formatPercent(value: number): string {
	return `${value < 10 ? value.toFixed(1) : value.toFixed(0)}%`;
}

function formatBytes(value: number): string {
	if (value >= GIBIBYTE) {
		const gibibytes = value / GIBIBYTE;
		return `${gibibytes < 10 ? gibibytes.toFixed(1) : gibibytes.toFixed(0)} GB`;
	}
	return `${Math.round(value / MEBIBYTE)} MB`;
}

function formatBytePair(used: number, total: number): string {
	return `${formatBytes(used)} / ${formatBytes(total)}`;
}

export function usageIndicatorClass(percent: number): string {
	if (percent >= 90) return "bg-destructive";
	if (percent >= 70) return "bg-warning";
	return "bg-success";
}

function UsageMeter({ value }: { value: number }) {
	const percent = Math.min(Math.max(value, 0), 100);
	return (
		<div className="bg-foreground/10 h-1 overflow-hidden rounded-full" aria-hidden>
			<div
				className={`${usageIndicatorClass(percent)} h-full rounded-full transition-[width,background-color] duration-500`}
				style={{ width: `${percent}%` }}
			/>
		</div>
	);
}

function UsageMetric({
	title,
	qaId,
	usedPercent,
	detail,
	subtitle,
	loading,
}: {
	title: string;
	qaId: string;
	usedPercent: number | null;
	detail?: string | undefined;
	subtitle?: string | undefined;
	loading: boolean;
}) {
	return (
		<article className="flex min-w-0 flex-col gap-2 px-4 py-3" data-qa-id={qaId}>
			<div className="flex min-w-0 items-baseline justify-between gap-2">
				<h3 className="text-muted-foreground text-xs font-medium">{title}</h3>
				{loading ? (
					<Skeleton className="h-4 w-10" />
				) : (
					<p className="text-foreground shrink-0 text-sm font-semibold tracking-tight tabular-nums">
						{usedPercent === null ? "Unavailable" : formatPercent(usedPercent)}
					</p>
				)}
			</div>
			<UsageMeter value={usedPercent ?? 0} />
			<div className="text-muted-foreground flex min-h-4 min-w-0 items-center gap-1.5 text-xs tabular-nums">
				{loading ? (
					<Skeleton className="h-3.5 w-28" />
				) : detail && subtitle ? (
					<>
						<span className="truncate">{detail}</span>
						<span aria-hidden>·</span>
						<span className="shrink-0">{subtitle}</span>
					</>
				) : subtitle ? (
					<span className="truncate">{subtitle}</span>
				) : null}
			</div>
		</article>
	);
}

export function SystemMonitor({
	usage,
	loading,
}: {
	usage: LocalInferenceUsage | undefined;
	loading: boolean;
}) {
	const systemCpuPercent = usage?.system.cpuPercent ?? null;
	const systemGpuMemoryUsedBytes = usage?.system.gpuMemoryUsedBytes ?? null;
	const systemGpuMemoryTotalBytes = usage?.system.gpuMemoryTotalBytes ?? null;
	const systemMemoryUsedBytes = usage?.system.memoryUsedBytes ?? 0;
	const systemMemoryTotalBytes = usage?.system.memoryTotalBytes ?? 0;
	const systemMemoryUsedPercent =
		systemMemoryTotalBytes === 0 ? null : (systemMemoryUsedBytes / systemMemoryTotalBytes) * 100;
	const systemGpuMemoryUsedPercent =
		systemGpuMemoryUsedBytes === null ||
		systemGpuMemoryTotalBytes === null ||
		systemGpuMemoryTotalBytes === 0
			? null
			: (systemGpuMemoryUsedBytes / systemGpuMemoryTotalBytes) * 100;

	return (
		<section
			aria-label="System Monitor"
			className="flex min-w-0 flex-col"
			data-qa-id="local-model-server-usage"
		>
			<div
				className={cn(
					SUMMARY_CARD_FILL,
					"divide-border-subtle grid min-w-0 divide-y overflow-hidden rounded-lg sm:grid-cols-3 sm:divide-x sm:divide-y-0",
				)}
			>
				<UsageMetric
					title="CPU"
					qaId="local-model-server-usage-cpu"
					usedPercent={systemCpuPercent}
					subtitle={systemCpuPercent === null ? undefined : "System usage"}
					loading={loading}
				/>
				<UsageMetric
					title="RAM"
					qaId="local-model-server-usage-ram"
					usedPercent={systemMemoryUsedPercent}
					detail={
						systemMemoryTotalBytes === 0
							? undefined
							: formatBytePair(systemMemoryUsedBytes, systemMemoryTotalBytes)
					}
					subtitle={
						systemMemoryTotalBytes === 0
							? undefined
							: `${formatBytes(systemMemoryTotalBytes - systemMemoryUsedBytes)} free`
					}
					loading={loading}
				/>
				<UsageMetric
					title="GPU"
					qaId="local-model-server-usage-gpu"
					usedPercent={systemGpuMemoryUsedPercent}
					detail={
						systemGpuMemoryUsedBytes === null || systemGpuMemoryTotalBytes === null
							? undefined
							: formatBytePair(systemGpuMemoryUsedBytes, systemGpuMemoryTotalBytes)
					}
					subtitle={
						systemGpuMemoryUsedBytes === null || systemGpuMemoryTotalBytes === null
							? undefined
							: `${formatBytes(systemGpuMemoryTotalBytes - systemGpuMemoryUsedBytes)} free`
					}
					loading={loading}
				/>
			</div>
		</section>
	);
}
