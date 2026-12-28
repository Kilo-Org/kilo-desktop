import { useState } from "react";
import { ChevronDownIcon, SearchIcon } from "lucide-react";

import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import { Input } from "@kilo-desktop/ui/components/input";
import { SettingsSection } from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_SURFACE } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	filterConfigSectionsByLayer,
	type ConfigSectionView,
	type LayerId,
	type MergedConfigEntry,
} from "../model/precedence";
import {
	formatCompactValue,
	LAYER_BADGE_CLASS,
	LAYER_RANK,
	LAYER_SHORT_LABEL,
} from "./layer-styles";

function ConfigEntryRow({
	sectionName,
	entry,
}: {
	readonly sectionName: string;
	readonly entry: MergedConfigEntry;
}) {
	const [open, setOpen] = useState(false);
	const shadowedContributions = entry.contributions.slice(0, -1);
	const hasDiskDiff = entry.serverDrift === "value-differs" && entry.diskValue !== undefined;
	const driftLabel =
		entry.serverDrift === "value-differs"
			? "Server ≠ disk"
			: entry.serverDrift === "disk-only"
				? "Pending reload"
				: null;
	const driftTitle =
		entry.serverDrift === "value-differs"
			? "Running kilo serve has a different value than disk config — restart/reload pending."
			: entry.serverDrift === "disk-only"
				? "Present in disk config but not loaded by running kilo serve yet."
				: undefined;

	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<div
				className="flex min-w-0 flex-col gap-2 px-4 py-3"
				data-qa-id="config-explorer-config-entry"
				data-section={sectionName}
				data-entry-key={entry.key}
				data-winning-layer={entry.winningLayer}
				data-drift={entry.serverDrift ?? "none"}
			>
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<code className="text-foreground font-mono text-xs font-medium break-all">
						{entry.key}
					</code>

					<div className="ml-auto flex flex-wrap items-center gap-1.5">
						{driftLabel ? (
							<Badge
								variant="outline"
								title={driftTitle}
								className="border-warning/30 bg-warning-surface text-warning h-5 px-2 text-[11px]"
								data-qa-id="config-explorer-drift-badge"
							>
								{driftLabel}
							</Badge>
						) : null}

						<Badge
							variant="outline"
							title={
								entry.note
									? `L${LAYER_RANK[entry.winningLayer]} ${LAYER_SHORT_LABEL[entry.winningLayer]} — ${entry.note}`
									: `L${LAYER_RANK[entry.winningLayer]} ${LAYER_SHORT_LABEL[entry.winningLayer]}`
							}
							className={cn("h-5 px-2 text-[11px]", LAYER_BADGE_CLASS[entry.winningLayer])}
						>
							L{LAYER_RANK[entry.winningLayer]} {LAYER_SHORT_LABEL[entry.winningLayer]}
						</Badge>

						{entry.owner ? (
							<Badge variant="secondary" className="h-5 px-2 font-mono text-[11px]">
								{entry.owner}
							</Badge>
						) : null}

						{shadowedContributions.length > 0 ? (
							<CollapsibleTrigger
								render={
									<Button
										type="button"
										variant="ghost"
										size="xs"
										className="text-muted-foreground h-5 gap-1 px-1.5 text-[11px]"
										data-qa-id="config-explorer-config-shadowed-toggle"
									/>
								}
							>
								{shadowedContributions.length} lower{" "}
								{shadowedContributions.length === 1 ? "layer" : "layers"}
								<ChevronDownIcon
									className={cn("size-3.5 transition-transform", open && "rotate-180")}
									aria-hidden="true"
								/>
							</CollapsibleTrigger>
						) : null}
					</div>
				</div>

				<pre className="bg-background/60 border-border-subtle max-h-48 overflow-auto rounded-md border px-2.5 py-2 font-mono text-[11px] leading-relaxed">
					{formatCompactValue(entry.value)}
				</pre>

				{hasDiskDiff ? (
					<div
						className="border-warning/30 bg-warning-surface space-y-1 rounded-md border px-2.5 py-2"
						data-qa-id="config-explorer-disk-diff"
					>
						<div className="text-warning text-[11px] font-medium">Disk value (pending reload)</div>
						<pre className="text-foreground max-h-32 overflow-auto font-mono text-[11px] leading-relaxed">
							{formatCompactValue(entry.diskValue)}
						</pre>
					</div>
				) : null}

				{shadowedContributions.length > 0 ? (
					<CollapsibleContent>
						<div
							className="border-border-subtle space-y-2 border-l-2 pl-3"
							data-qa-id="config-explorer-config-shadowed-list"
						>
							{shadowedContributions.map((contribution) => (
								<div key={contribution.layer} className="space-y-1">
									<div className="flex flex-wrap items-center gap-1.5 text-[11px]">
										<Badge
											variant="outline"
											className={cn(
												"h-4 px-1.5 text-[10px] opacity-80",
												LAYER_BADGE_CLASS[contribution.layer],
											)}
										>
											L{LAYER_RANK[contribution.layer]} {LAYER_SHORT_LABEL[contribution.layer]}
										</Badge>
										{contribution.owner ? (
											<Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px]">
												{contribution.owner}
											</Badge>
										) : null}
										<span className="text-muted-foreground">merged / shadowed below</span>
									</div>
									<pre className="bg-muted/40 text-muted-foreground max-h-36 overflow-auto rounded px-2 py-1.5 font-mono text-[11px]">
										{formatCompactValue(contribution.value)}
									</pre>
								</div>
							))}
						</div>
					</CollapsibleContent>
				) : null}
			</div>
		</Collapsible>
	);
}

interface ConfigTabProps {
	readonly sections: readonly ConfigSectionView[];
	readonly selectedLayer: LayerId | null;
}

export function ConfigTab({ sections, selectedLayer }: ConfigTabProps) {
	const [search, setSearch] = useState("");
	const query = search.trim().toLowerCase();

	const filteredSections = filterConfigSectionsByLayer(sections, selectedLayer)
		.map((section) => {
			const entries = section.entries.filter((entry) => {
				if (!query) return true;
				return (
					section.name.toLowerCase().includes(query) ||
					entry.key.toLowerCase().includes(query) ||
					(entry.owner?.toLowerCase().includes(query) ?? false) ||
					formatCompactValue(entry.value).toLowerCase().includes(query)
				);
			});
			return { ...section, entries };
		})
		.filter((section) => section.entries.length > 0);

	return (
		<div className="flex min-w-0 flex-col gap-4" data-qa-id="config-explorer-config-tab">
			<div className="relative">
				<SearchIcon
					className="text-muted-foreground pointer-events-none absolute top-1/2 left-3.75 size-3.5 -translate-y-1/2"
					aria-hidden="true"
				/>
				<Input
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					placeholder="Filter merged config sections (mcp, provider, agent, command, plugin, indexing…)"
					className="h-8 pl-9.5 text-xs"
					aria-label="Filter config entries"
					data-qa-id="config-explorer-config-search"
				/>
			</div>

			{filteredSections.length === 0 ? (
				<div
					className="bg-foreground/[0.045] text-muted-foreground rounded-lg px-4 py-6 text-center text-xs"
					data-qa-id="config-explorer-config-empty"
				>
					No non-permission configuration sections match the current filter.
				</div>
			) : (
				filteredSections.map((section) => (
					<SettingsSection
						key={section.name}
						title={`${section.name} (${section.entries.length})`}
						data-qa-id={`config-explorer-section-${section.name}`}
					>
						<div className={SUMMARY_CARD_SURFACE}>
							{section.entries.map((entry) => (
								<ConfigEntryRow
									key={`${section.name}:${entry.key}`}
									sectionName={section.name}
									entry={entry}
								/>
							))}
						</div>
					</SettingsSection>
				))
			)}
		</div>
	);
}
