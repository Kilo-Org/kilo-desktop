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
import { SUMMARY_CARD_SURFACE } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	filterPermissionsByLayer,
	type ConfigExplorerModel,
	type EffectivePermissionRule,
	type LayerId,
	type PermissionAction,
	type SourcedPermissionRule,
} from "../model/precedence";
import {
	ACTION_BADGE_CLASS,
	LAYER_BADGE_CLASS,
	LAYER_RANK,
	LAYER_SHORT_LABEL,
} from "./layer-styles";

type ActionFilter = "all" | PermissionAction;

const ACTION_FILTERS: readonly ActionFilter[] = ["all", "allow", "ask", "deny"];
const INLINE_SHADOWED_LIMIT = 4;

function ShadowedRuleList({ losers }: { readonly losers: readonly SourcedPermissionRule[] }) {
	return (
		<div
			className="border-border-subtle mt-0.5 space-y-1 border-l-2 pl-3"
			data-qa-id="config-explorer-shadowed-list"
		>
			{losers.map((shadow) => (
				<div
					key={shadow.id}
					className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs"
				>
					<Badge
						variant="outline"
						className={cn(
							"h-4 shrink-0 px-1.5 font-mono text-[10px] uppercase line-through opacity-75",
							ACTION_BADGE_CLASS[shadow.action],
						)}
					>
						{shadow.action}
					</Badge>
					<code
						title={`${shadow.permission} : ${shadow.pattern}`}
						className="min-w-0 truncate font-mono text-[11px] line-through"
					>
						{shadow.permission} : {shadow.pattern}
					</code>
					<div className="ml-auto flex shrink-0 items-center gap-1.5">
						{shadow.owner ? (
							<Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px]">
								{shadow.owner}
							</Badge>
						) : null}
						<Badge
							variant="outline"
							title={
								shadow.note
									? `L${LAYER_RANK[shadow.layer]} ${LAYER_SHORT_LABEL[shadow.layer]} — ${shadow.note}`
									: `L${LAYER_RANK[shadow.layer]} ${LAYER_SHORT_LABEL[shadow.layer]}`
							}
							className={cn(
								"h-4 px-1.5 font-mono text-[10px] opacity-80",
								LAYER_BADGE_CLASS[shadow.layer],
							)}
						>
							L{LAYER_RANK[shadow.layer]}
						</Badge>
					</div>
				</div>
			))}
		</div>
	);
}

function PermissionRuleRow({ rule }: { readonly rule: EffectivePermissionRule }) {
	const [shadowedOpen, setShadowedOpen] = useState(false);
	const losers = rule.shadowed;
	const detailTitle = [
		rule.toolTitle ? `${rule.toolTitle}${rule.toolKey ? ` (${rule.toolKey})` : ""}` : null,
		rule.note ?? null,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<div
			className="flex min-w-0 flex-col gap-1.5 px-4 py-2.5"
			data-qa-id="config-explorer-permission-row"
			data-permission={rule.permission}
			data-pattern={rule.pattern}
			data-layer={rule.layer}
			data-action={rule.action}
		>
			<div className="flex min-w-0 items-center gap-2">
				<Badge
					variant="outline"
					className={cn(
						"h-5 min-w-12 shrink-0 justify-center font-mono text-[11px] uppercase",
						ACTION_BADGE_CLASS[rule.action],
					)}
				>
					{rule.action}
				</Badge>

				<code
					title={detailTitle || rule.permission}
					className="text-foreground shrink-0 font-mono text-xs font-medium"
				>
					{rule.permission}
				</code>
				<span className="text-muted-foreground shrink-0 text-xs">:</span>
				<code
					title={rule.pattern}
					className="bg-muted/70 text-foreground min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-xs"
				>
					{rule.pattern}
				</code>

				<div className="ml-auto flex shrink-0 items-center gap-1.5">
					{rule.owner ? (
						<Badge
							variant="secondary"
							className="h-5 px-2 font-mono text-[11px]"
							data-qa-id="config-explorer-rule-owner"
						>
							{rule.owner}
						</Badge>
					) : null}

					<Badge
						variant="outline"
						title={
							rule.note
								? `L${LAYER_RANK[rule.layer]} ${LAYER_SHORT_LABEL[rule.layer]} — ${rule.note}`
								: `L${LAYER_RANK[rule.layer]} ${LAYER_SHORT_LABEL[rule.layer]}`
						}
						className={cn("h-5 px-1.5 font-mono text-[11px]", LAYER_BADGE_CLASS[rule.layer])}
						data-qa-id="config-explorer-rule-layer-badge"
					>
						L{LAYER_RANK[rule.layer]}
					</Badge>
				</div>
			</div>

			{losers.length > 0 && losers.length <= INLINE_SHADOWED_LIMIT ? (
				<ShadowedRuleList losers={losers} />
			) : losers.length > INLINE_SHADOWED_LIMIT ? (
				<Collapsible open={shadowedOpen} onOpenChange={setShadowedOpen}>
					<CollapsibleTrigger
						render={
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="text-muted-foreground h-5 w-fit gap-1 px-1.5 text-[11px]"
								data-qa-id="config-explorer-shadowed-toggle"
							/>
						}
					>
						{losers.length} overridden rules
						<ChevronDownIcon
							className={cn("size-3 transition-transform", shadowedOpen && "rotate-180")}
							aria-hidden="true"
						/>
					</CollapsibleTrigger>
					<CollapsibleContent>
						<ShadowedRuleList losers={losers} />
					</CollapsibleContent>
				</Collapsible>
			) : null}
		</div>
	);
}

interface PermissionsTabProps {
	readonly model: ConfigExplorerModel;
	readonly selectedLayer: LayerId | null;
}

export function PermissionsTab({ model, selectedLayer }: PermissionsTabProps) {
	const [search, setSearch] = useState("");
	const [actionFilter, setActionFilter] = useState<ActionFilter>("all");

	const query = search.trim().toLowerCase();
	const filtered = filterPermissionsByLayer(model.effectivePermissions, selectedLayer).filter(
		(rule) => {
			if (actionFilter !== "all" && rule.action !== actionFilter) return false;
			if (!query) return true;
			return (
				rule.permission.toLowerCase().includes(query) ||
				rule.pattern.toLowerCase().includes(query) ||
				(rule.owner?.toLowerCase().includes(query) ?? false) ||
				(rule.toolTitle?.toLowerCase().includes(query) ?? false) ||
				rule.shadowed.some(
					(shadow) =>
						shadow.permission.toLowerCase().includes(query) ||
						shadow.pattern.toLowerCase().includes(query),
				)
			);
		},
	);

	return (
		<div className="flex min-w-0 flex-col gap-4" data-qa-id="config-explorer-permissions-tab">
			<div className="flex flex-wrap items-center gap-2">
				<div className="relative min-w-[200px] flex-1">
					<SearchIcon
						className="text-muted-foreground pointer-events-none absolute top-1/2 left-3.75 size-3.5 -translate-y-1/2"
						aria-hidden="true"
					/>
					<Input
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Filter rules by permission, pattern, or plugin owner…"
						className="h-8 pl-9.5 text-xs"
						aria-label="Filter permission rules"
						data-qa-id="config-explorer-permissions-search"
					/>
				</div>

				<div className="flex items-center gap-1">
					{ACTION_FILTERS.map((filter) => (
						<Button
							key={filter}
							type="button"
							variant={actionFilter === filter ? "secondary" : "ghost"}
							size="xs"
							className="font-mono text-xs capitalize"
							data-qa-id={`config-explorer-action-filter-${filter}`}
							onClick={() => setActionFilter(filter)}
						>
							{filter}
						</Button>
					))}
				</div>
			</div>

			{filtered.length === 0 ? (
				<div
					className="bg-foreground/[0.045] text-muted-foreground rounded-lg px-4 py-6 text-center text-xs"
					data-qa-id="config-explorer-permissions-empty"
				>
					No permission rules match the current filter.
				</div>
			) : (
				<div className={SUMMARY_CARD_SURFACE}>
					{filtered.map((rule) => (
						<PermissionRuleRow key={rule.id} rule={rule} />
					))}
				</div>
			)}
		</div>
	);
}
