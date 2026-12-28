import { cn } from "@kilo-desktop/ui/lib/utils";

const FIT_MARKERS = {
	"runs-great": "bg-success",
	"runs-well": "bg-info",
	"tight-fit": "bg-warning",
	"runs-slowly": "bg-warning",
	"doesnt-fit": "bg-destructive",
} as const;

export type ModelFitKind = keyof typeof FIT_MARKERS;

/** How well a local model runs on this machine: a coloured dot and its label. */
export function ModelFitIndicator({
	kind,
	label,
	className,
}: {
	kind: ModelFitKind;
	label: string;
	className?: string | undefined;
}) {
	return (
		<span className={cn("inline-flex items-center gap-2 text-xs font-medium", className)}>
			<span className={cn("size-2 shrink-0 rounded-full", FIT_MARKERS[kind])} aria-hidden="true" />
			<span>{label}</span>
		</span>
	);
}
