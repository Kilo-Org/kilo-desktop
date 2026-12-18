import { FolderOpenIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";

import type { LiveConfigLayer } from "@kilo-desktop/plugin-core/contracts";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import { CopyButton } from "@kilo-desktop/ui/components/copy-button";
import { SUMMARY_CARD_FILL } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { LayerId, LayerSummary } from "../model/precedence";
import { LAYER_BADGE_CLASS, LAYER_STATUS_LABEL } from "./layer-styles";

interface RawLayersTabProps {
	readonly layers: readonly LayerSummary[];
	readonly liveConfig: LiveConfigLayer;
	readonly selectedLayer: LayerId | null;
	readonly onRevealPath?: ((filePath: string) => void) | undefined;
	readonly writeClipboard?: ((text: string) => Promise<void>) | undefined;
}

function EffectiveServerConfigCard({
	liveConfig,
	writeClipboard,
}: {
	readonly liveConfig: LiveConfigLayer;
	readonly writeClipboard?: ((text: string) => Promise<void>) | undefined;
}) {
	if (liveConfig.status === "server-stopped") return null;

	if (liveConfig.status === "unavailable") {
		return (
			<div
				className={cn(SUMMARY_CARD_FILL, "flex min-w-0 flex-col gap-3 rounded-lg p-4")}
				data-qa-id="config-explorer-raw-live-config-error"
			>
				<div className="flex flex-wrap items-center gap-2">
					<Badge
						variant="outline"
						className="border-destructive/30 bg-destructive/10 text-destructive font-mono"
					>
						Unavailable
					</Badge>
					<h3 className="text-sm font-medium">Effective server config (GET /config)</h3>
				</div>
				<div className="border-destructive/30 bg-destructive/10 text-destructive flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
					<TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
					<span>
						{liveConfig.error ?? "Could not read effective config from running kilo serve."}
					</span>
				</div>
			</div>
		);
	}

	if (!liveConfig.rawRedacted) return null;

	return (
		<div
			className={cn(SUMMARY_CARD_FILL, "flex min-w-0 flex-col gap-3 rounded-lg p-4")}
			data-qa-id="config-explorer-raw-live-config"
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0 space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						<Badge
							variant="outline"
							className="border-success/30 bg-success-surface text-success font-mono"
						>
							Live
						</Badge>
						<h3 className="text-sm font-medium">Effective server config (GET /config)</h3>
					</div>
					<p className="text-muted-foreground text-xs">
						Redacted merged configuration currently active in the running kilo serve instance.
					</p>
				</div>

				{writeClipboard ? (
					<CopyButton
						value={liveConfig.rawRedacted}
						writeText={writeClipboard}
						label="Copy redacted effective JSON"
						data-qa-id="config-explorer-raw-copy-live-config"
					/>
				) : null}
			</div>

			<pre
				className="bg-background/70 border-border-subtle max-h-[360px] overflow-auto rounded-md border p-3 font-mono text-xs leading-relaxed"
				data-qa-id="config-explorer-raw-json-live-config"
			>
				{liveConfig.rawRedacted}
			</pre>
		</div>
	);
}

function RawLayerCard({
	layer,
	onRevealPath,
	writeClipboard,
}: {
	readonly layer: LayerSummary;
	readonly onRevealPath?: ((filePath: string) => void) | undefined;
	readonly writeClipboard?: ((text: string) => Promise<void>) | undefined;
}) {
	return (
		<div
			className={cn(SUMMARY_CARD_FILL, "flex min-w-0 flex-col gap-3 rounded-lg p-4")}
			data-qa-id={`config-explorer-raw-card-${layer.id}`}
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0 space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						<Badge variant="outline" className={cn("font-mono", LAYER_BADGE_CLASS[layer.id])}>
							L{layer.rank}
						</Badge>
						<h3 className="text-sm font-medium">{layer.label}</h3>
						<Badge variant="outline" className="text-muted-foreground text-[11px]">
							{LAYER_STATUS_LABEL[layer.status]}
						</Badge>
					</div>
					<p className="text-muted-foreground text-xs">{layer.description}</p>
					{layer.files && layer.files.length > 1 ? (
						<div className="text-muted-foreground space-y-0.5 text-[11px]">
							<div>Merged {layer.files.length} files (lowest → highest):</div>
							{layer.files.map((filePath) => (
								<div key={filePath} className="truncate font-mono" title={filePath}>
									{filePath}
								</div>
							))}
						</div>
					) : layer.path ? (
						<p className="text-muted-foreground truncate font-mono text-[11px]">{layer.path}</p>
					) : null}
				</div>

				<div className="flex shrink-0 items-center gap-1">
					{layer.path && layer.canReveal && onRevealPath ? (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => onRevealPath(layer.path!)}
							data-qa-id={`config-explorer-raw-reveal-${layer.id}`}
						>
							<FolderOpenIcon className="size-3.5" aria-hidden="true" />
							Reveal
						</Button>
					) : null}
					{layer.rawRedacted && writeClipboard ? (
						<CopyButton
							value={layer.rawRedacted}
							writeText={writeClipboard}
							label="Copy redacted JSON"
							data-qa-id={`config-explorer-raw-copy-${layer.id}`}
						/>
					) : null}
				</div>
			</div>

			{layer.parseError ? (
				<div
					className="border-destructive/30 bg-destructive/10 text-destructive flex items-start gap-2 rounded-md border px-3 py-2 text-xs"
					data-qa-id={`config-explorer-raw-parse-error-${layer.id}`}
				>
					<TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
					<span>
						{layer.path
							? `${layer.parseError} (Raw file text is withheld on parse error so unredacted secrets cannot cross IPC.)`
							: layer.parseError}
					</span>
				</div>
			) : layer.id === "runtime-approved" ? (
				<div
					className="border-destructive/25 bg-destructive/5 text-muted-foreground flex items-start gap-2 rounded-md border border-dashed px-3 py-3 text-xs"
					data-qa-id="config-explorer-raw-runtime-note"
				>
					<InfoIcon className="text-destructive mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
					<span>
						Runtime in-memory <code className="font-mono">approved</code> rules live inside the
						running <code className="font-mono">kilo serve</code> workspace instance when you click
						&ldquo;Always allow&rdquo;. They are not queryable via Kilo&apos;s HTTP API and are
						cleared when <code className="font-mono">kilo serve</code> restarts.
					</span>
				</div>
			) : layer.rawRedacted ? (
				<pre
					className="bg-background/70 border-border-subtle max-h-[360px] overflow-auto rounded-md border p-3 font-mono text-xs leading-relaxed"
					data-qa-id={`config-explorer-raw-json-${layer.id}`}
				>
					{layer.rawRedacted}
				</pre>
			) : (
				<div
					className="bg-background/40 text-muted-foreground rounded-md px-3 py-4 text-center text-xs"
					data-qa-id={`config-explorer-raw-empty-${layer.id}`}
				>
					{layer.statusNote ?? "No configuration data present in this layer."}
				</div>
			)}
		</div>
	);
}

export function RawLayersTab({
	layers,
	liveConfig,
	selectedLayer,
	onRevealPath,
	writeClipboard,
}: RawLayersTabProps) {
	const visibleLayers = selectedLayer
		? layers.filter((layer) => layer.id === selectedLayer)
		: layers;

	return (
		<div className="flex min-w-0 flex-col gap-3" data-qa-id="config-explorer-raw-tab">
			{selectedLayer === null ? (
				<EffectiveServerConfigCard liveConfig={liveConfig} writeClipboard={writeClipboard} />
			) : null}
			{visibleLayers.map((layer) => (
				<RawLayerCard
					key={layer.id}
					layer={layer}
					onRevealPath={onRevealPath}
					writeClipboard={writeClipboard}
				/>
			))}
		</div>
	);
}
