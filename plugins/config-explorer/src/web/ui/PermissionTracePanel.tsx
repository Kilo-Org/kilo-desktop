import { useState } from "react";
import { ArrowRightIcon, ChevronDownIcon, CircleCheckIcon, InfoIcon, PlayIcon } from "lucide-react";

import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { SUMMARY_CARD_FILL } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { evaluatePermissionTrace, type ConfigExplorerModel } from "../model/precedence";
import {
	ACTION_BADGE_CLASS,
	LAYER_BADGE_CLASS,
	LAYER_RANK,
	LAYER_SHORT_LABEL,
} from "./layer-styles";

const TRACE_PRESETS = [
	{ label: "bash · tar -xf x.tar", permission: "bash", pattern: "tar -xf x.tar" },
	{ label: "read · .env", permission: "read", pattern: ".env" },
	{ label: "suggest · *", permission: "suggest", pattern: "*" },
	{ label: "edit · src/app.ts", permission: "edit", pattern: "src/app.ts" },
] as const;

interface PermissionTracePanelProps {
	readonly model: ConfigExplorerModel;
}

export function PermissionTracePanel({ model }: PermissionTracePanelProps) {
	const [open, setOpen] = useState(false);
	const [permission, setPermission] = useState("bash");
	const [pattern, setPattern] = useState("tar -xf x.tar");

	const trace = evaluatePermissionTrace(model, { permission, pattern });
	const selectedTool = model.desktopTools.find((tool) => tool.wireName === permission);

	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<div
				className={cn(SUMMARY_CARD_FILL, "flex min-w-0 flex-col overflow-hidden rounded-lg")}
				data-qa-id="config-explorer-trace-panel"
			>
				<CollapsibleTrigger
					render={
						<button
							type="button"
							data-qa-id="config-explorer-trace-toggle"
							aria-expanded={open}
							className="hover:bg-foreground/[0.03] flex w-full min-w-0 items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors"
						/>
					}
				>
					<div className="flex min-w-0 items-center gap-2">
						<PlayIcon className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
						<h3 className="text-sm font-medium">Permission Trace Evaluator</h3>
					</div>

					<ChevronDownIcon
						className={cn(
							"text-muted-foreground size-3.5 shrink-0 transition-transform",
							open && "rotate-180",
						)}
						aria-hidden="true"
					/>
				</CollapsibleTrigger>

				<CollapsibleContent>
					<div className="border-border-subtle flex min-w-0 flex-col gap-3 border-t p-4">
						<div className="flex flex-col gap-1">
							<span className="text-muted-foreground text-xs font-medium">
								Pick desktop tool ({model.desktopTools.length})
							</span>
							<Select
								value={selectedTool ? selectedTool.wireName : "__custom__"}
								onValueChange={(value) => {
									if (!value || value === "__custom__") return;
									setPermission(value);
									setPattern("*");
								}}
							>
								<SelectTrigger
									size="sm"
									className="h-8 w-full"
									aria-label="Desktop tool preset"
									data-qa-id="config-explorer-trace-tool-select"
								>
									<SelectValue>
										{selectedTool ? selectedTool.wireName : "Choose kilo.core/tool…"}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="__custom__">Custom permission…</SelectItem>
									{model.desktopTools.map((tool) => (
										<SelectItem key={tool.wireName} value={tool.wireName}>
											<span className="font-mono text-xs">{tool.wireName}</span>
											<span className="text-muted-foreground ml-auto pl-3 text-[11px]">
												{tool.pluginId} · {tool.approval}
											</span>
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>

						<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
							<div className="flex flex-col gap-1">
								<label
									htmlFor="trace-permission-input"
									className="text-muted-foreground text-xs font-medium"
								>
									Permission / tool name
								</label>
								<Input
									id="trace-permission-input"
									value={permission}
									onChange={(event) => setPermission(event.target.value)}
									placeholder="e.g. bash, read, desktop_files_open"
									className="h-8 font-mono text-xs"
									data-qa-id="config-explorer-trace-permission-input"
								/>
							</div>

							<div className="flex flex-col gap-1">
								<label
									htmlFor="trace-pattern-input"
									className="text-muted-foreground text-xs font-medium"
								>
									Pattern / argument
								</label>
								<Input
									id="trace-pattern-input"
									value={pattern}
									onChange={(event) => setPattern(event.target.value)}
									placeholder="e.g. tar -xf x.tar or *"
									className="h-8 font-mono text-xs"
									data-qa-id="config-explorer-trace-pattern-input"
								/>
							</div>
						</div>

						<div className="flex flex-wrap items-center gap-1.5">
							{TRACE_PRESETS.map((preset) => (
								<Button
									key={preset.label}
									type="button"
									variant="outline"
									size="xs"
									className="font-mono text-[11px]"
									data-qa-id={`config-explorer-trace-preset-${preset.permission}`}
									onClick={() => {
										setPermission(preset.permission);
										setPattern(preset.pattern);
									}}
								>
									{preset.label}
								</Button>
							))}
						</div>

						<div
							className="border-border-subtle bg-background/60 flex flex-col gap-2 rounded-md border p-3"
							data-qa-id="config-explorer-trace-result"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex flex-wrap items-center gap-2 text-xs">
									<span className="text-muted-foreground">Winning decision:</span>
									{trace.winner ? (
										<>
											<Badge
												variant="outline"
												className={cn(
													"font-mono uppercase",
													ACTION_BADGE_CLASS[trace.winner.action],
												)}
												data-qa-id="config-explorer-trace-winner-action"
											>
												{trace.winner.action}
											</Badge>
											<ArrowRightIcon
												className="text-muted-foreground size-3.5"
												aria-hidden="true"
											/>
											<Badge
												variant="outline"
												className={cn(LAYER_BADGE_CLASS[trace.winner.layer])}
												data-qa-id="config-explorer-trace-winner-layer"
											>
												L{LAYER_RANK[trace.winner.layer]} {LAYER_SHORT_LABEL[trace.winner.layer]}
											</Badge>
											{trace.winner.owner ? (
												<Badge variant="secondary" className="font-mono text-[11px]">
													{trace.winner.owner}
												</Badge>
											) : null}
										</>
									) : (
										<span className="text-muted-foreground">No matching rule</span>
									)}
								</div>
								<span className="text-muted-foreground font-mono text-[11px]">
									{trace.matches.length} matching {trace.matches.length === 1 ? "rule" : "rules"}
								</span>
							</div>

							{trace.matches.length > 0 ? (
								<ol className="divide-border-subtle divide-y">
									{trace.matches.map((match, index) => (
										<li
											key={match.id}
											data-qa-id={`config-explorer-trace-step-${index}`}
											data-winner={match.isWinner ? "true" : "false"}
											className={cn(
												"flex flex-wrap items-center gap-2 py-1.5 text-xs",
												!match.isWinner && "text-muted-foreground opacity-75",
											)}
										>
											<span className="w-5 shrink-0 font-mono text-[11px]">{index + 1}.</span>
											<Badge
												variant="outline"
												className={cn("h-4 px-1.5 text-[11px]", LAYER_BADGE_CLASS[match.layer])}
											>
												L{LAYER_RANK[match.layer]} {LAYER_SHORT_LABEL[match.layer]}
											</Badge>
											<code className={cn("font-mono text-xs", !match.isWinner && "line-through")}>
												{match.permission} : {match.pattern}
											</code>
											<ArrowRightIcon className="text-muted-foreground size-3" aria-hidden="true" />
											<Badge
												variant="outline"
												className={cn(
													"h-4 px-1.5 font-mono text-[11px] uppercase",
													ACTION_BADGE_CLASS[match.action],
													!match.isWinner && "line-through opacity-75",
												)}
											>
												{match.action}
											</Badge>
											{match.owner ? (
												<Badge variant="secondary" className="h-4 px-1.5 font-mono text-[11px]">
													{match.owner}
												</Badge>
											) : null}
											{match.isWinner ? (
												<span className="text-success ml-auto inline-flex items-center gap-1 text-[11px] font-medium">
													<CircleCheckIcon className="size-3.5" aria-hidden="true" />
													Wins
												</span>
											) : (
												<span className="ml-auto text-[11px]">Overridden</span>
											)}
										</li>
									))}
								</ol>
							) : null}

							<div className="border-destructive/20 bg-destructive/5 text-muted-foreground flex items-start gap-2 rounded border border-dashed px-2.5 py-2 text-[11px] leading-snug">
								<InfoIcon
									className="text-destructive mt-0.5 size-3.5 shrink-0"
									aria-hidden="true"
								/>
								<span>
									<strong className="text-foreground">Layer 8 (Runtime approved):</strong>{" "}
									{trace.runtimeCaveat}
								</span>
							</div>
						</div>
					</div>
				</CollapsibleContent>
			</div>
		</Collapsible>
	);
}
