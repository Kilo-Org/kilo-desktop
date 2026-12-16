import { ArrowDownIcon, FolderOpenIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { LayerId, LayerSummary } from "../model/precedence";
import { LAYER_BADGE_CLASS, LAYER_STATUS_LABEL } from "./layer-styles";

interface LayerWaterfallProps {
	readonly layers: readonly LayerSummary[];
	readonly selectedLayer: LayerId | null;
	readonly onSelectLayer: (layer: LayerId | null) => void;
	readonly onRevealPath?: ((filePath: string) => void) | undefined;
}

function compactSubtitle(layer: LayerSummary): string {
	if (layer.parseError) return layer.parseError;
	if (layer.statusNote) return layer.statusNote;
	if (layer.path) {
		const segments = layer.path.split(/[\\/]/).filter(Boolean);
		const tail = segments.slice(-2).join("/");
		return layer.status === "absent" ? `${tail} (absent)` : tail;
	}
	return LAYER_STATUS_LABEL[layer.status];
}

/**
 * Vertical precedence column ordered lowest (L1) → highest (L8) with a visual
 * override spine showing that later layers override earlier ones.
 */
export function LayerWaterfall({
	layers,
	selectedLayer,
	onSelectLayer,
	onRevealPath,
}: LayerWaterfallProps) {
	const activeCount = layers.filter((layer) => layer.status === "active").length;

	return (
		<TooltipProvider>
			<aside
				className="border-border-subtle flex w-60 shrink-0 flex-col gap-2 overflow-y-auto border-r p-3"
				aria-label="Precedence stack (L1 lowest to L8 highest)"
				data-qa-id="config-explorer-layer-waterfall"
			>
				<div className="flex items-center justify-between px-1">
					<span className="text-xs font-semibold tracking-tight">Precedence</span>
					<span className="text-muted-foreground inline-flex items-center gap-1 text-[11px]">
						<ArrowDownIcon className="size-3" aria-hidden="true" />
						Last wins
					</span>
				</div>

				<button
					type="button"
					onClick={() => onSelectLayer(null)}
					aria-pressed={selectedLayer === null}
					data-qa-id="config-explorer-layer-all"
					className={cn(
						"flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs font-medium transition-colors",
						selectedLayer === null
							? "border-foreground/25 bg-state-selected text-foreground"
							: "border-transparent text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
					)}
				>
					<span>All layers</span>
					<span className="font-mono text-[11px] opacity-75">
						{activeCount}/{layers.length}
					</span>
				</button>

				<div className="relative flex flex-col gap-1">
					<div
						aria-hidden="true"
						className="bg-border pointer-events-none absolute top-4 bottom-4 left-[1.125rem] w-px"
					/>

					{layers.map((layer) => {
						const dimmed =
							layer.status === "absent" ||
							layer.status === "unselected" ||
							layer.status === "empty";
						const isSelected = selectedLayer === layer.id;

						return (
							<div
								key={layer.id}
								className={cn(
									"relative flex min-w-0 items-start gap-1 rounded-md border transition-colors",
									isSelected
										? "border-foreground/20 bg-state-selected"
										: "border-transparent hover:bg-foreground/[0.04]",
									dimmed && !isSelected && "opacity-55 hover:opacity-90",
								)}
							>
								<Tooltip>
									<TooltipTrigger
										render={
											<button
												type="button"
												onClick={() => onSelectLayer(isSelected ? null : layer.id)}
												aria-pressed={isSelected}
												data-qa-id={`config-explorer-layer-${layer.id}`}
												data-layer-status={layer.status}
												className="flex min-w-0 flex-1 items-start gap-2 px-1.5 py-1.5 text-left"
											/>
										}
									>
										<span
											className={cn(
												"relative z-10 mt-0.5 inline-flex h-5 min-w-7 shrink-0 items-center justify-center rounded-full border px-1 font-mono text-[10px] font-semibold",
												LAYER_BADGE_CLASS[layer.id],
											)}
										>
											L{layer.rank}
										</span>

										<div className="min-w-0 flex-1">
											<span className="block truncate text-xs font-medium">{layer.shortLabel}</span>
											<p className="text-muted-foreground truncate text-[11px] leading-snug">
												{compactSubtitle(layer)}
											</p>
										</div>
									</TooltipTrigger>

									<TooltipContent
										side="right"
										className="flex-col items-start gap-1 py-2 text-left"
									>
										<div className="flex items-center gap-1.5">
											<span className="font-mono font-semibold">L{layer.rank}</span>
											<span className="font-medium">{layer.label}</span>
											<span className="text-muted-foreground">
												· {LAYER_STATUS_LABEL[layer.status]}
											</span>
										</div>
										<span className="text-muted-foreground leading-snug">
											{layer.parseError ?? layer.statusNote ?? layer.description}
										</span>
										{layer.path ? (
											<span className="text-muted-foreground font-mono text-[11px] break-all">
												{layer.path}
											</span>
										) : null}
										{layer.permissionCount > 0 || layer.configSectionCount > 0 ? (
											<span className="text-muted-foreground font-mono text-[11px]">
												{layer.permissionCount} {layer.permissionCount === 1 ? "rule" : "rules"}
												{layer.configSectionCount > 0
													? ` · ${layer.configSectionCount} ${layer.configSectionCount === 1 ? "section" : "sections"}`
													: ""}
											</span>
										) : null}
									</TooltipContent>
								</Tooltip>

								<div className="mt-1 mr-2 flex shrink-0 items-center gap-1">
									{layer.path && layer.canReveal && onRevealPath ? (
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											aria-label={`Reveal ${layer.label} in folder`}
											data-qa-id={`config-explorer-reveal-${layer.id}`}
											onClick={() => onRevealPath(layer.path!)}
										>
											<FolderOpenIcon className="size-3.5" aria-hidden="true" />
										</Button>
									) : null}
									<span className="text-muted-foreground min-w-4 text-right font-mono text-[10px] tabular-nums">
										{layer.permissionCount > 0 ? layer.permissionCount : ""}
									</span>
								</div>
							</div>
						);
					})}
				</div>
			</aside>
		</TooltipProvider>
	);
}
