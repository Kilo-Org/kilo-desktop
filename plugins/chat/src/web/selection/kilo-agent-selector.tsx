"use client";

import { CheckIcon, ChevronDownIcon, FastForwardIcon, HandIcon } from "lucide-react";
import { useState, type FC, type KeyboardEvent } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { AutoApprove, type ApprovalMode, type ComposerActionImplementation } from "../../contracts";
import { useChatAgentSelection } from "./ChatAgentSelectionContext";
import { findCatalogAgent, OPTIMISTIC_AGENT_CATALOG } from "./agent-catalog";

const selectApprovalMode = (state: { mode: ApprovalMode }) => state.mode;

const AGENT_POPOVER_COLLISION_AVOIDANCE = {
	side: "flip",
	align: "shift",
	fallbackAxisSide: "none",
} as const;

/**
 * Unified execution capsule: combines Agent selection and tool Approval Mode
 * (`Manual` / `Auto`) into one quiet split-hit pill with an inline 1-click
 * approval toggle and a single-column popover.
 */
export const KiloAgentSelectorView: FC = () => {
	const [open, setOpen] = useState(false);
	const [highlightIndex, setHighlightIndex] = useState<number | undefined>(undefined);
	const { agent, setAgent, catalog, isCatalogPending, isCatalogError } = useChatAgentSelection();
	const autoApprove = useDomainObject(AutoApprove);
	const approvalMode = useDomainObjectState(AutoApprove, selectApprovalMode) ?? "manual";

	const displayCatalog = catalog ?? (isCatalogPending ? OPTIMISTIC_AGENT_CATALOG : undefined);
	const agents = displayCatalog?.agents ?? [];
	const selected = findCatalogAgent(displayCatalog, agent);
	const SelectedIcon = selected?.icon;
	const isTriggerDisabled = isCatalogError || agents.length === 0;

	const [wasOpen, setWasOpen] = useState(open);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (!open) setHighlightIndex(undefined);
	}

	const selectedIndex = agents.findIndex((entry) => entry.name === agent);
	const activeIndex =
		highlightIndex !== undefined && highlightIndex >= 0 && highlightIndex < agents.length
			? highlightIndex
			: selectedIndex >= 0
				? selectedIndex
				: 0;

	const setApprovalMode = (mode: ApprovalMode) =>
		void autoApprove?.methods.setMode({ mode }).catch(() => undefined);

	const toggleApproval = () => {
		setApprovalMode(approvalMode === "auto" ? "manual" : "auto");
	};

	const selectAgent = (name: string) => {
		setAgent(name);
		setOpen(false);
	};

	const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (agents.length === 0) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			setHighlightIndex((activeIndex + 1) % agents.length);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			setHighlightIndex((activeIndex - 1 + agents.length) % agents.length);
		} else if (event.key === "Home") {
			event.preventDefault();
			setHighlightIndex(0);
		} else if (event.key === "End") {
			event.preventDefault();
			setHighlightIndex(agents.length - 1);
		} else if (event.key === "Enter") {
			const target = agents[activeIndex];
			if (target) {
				event.preventDefault();
				selectAgent(target.name);
			}
		}
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<div
				data-qa-id="kilo-agent-selector-capsule"
				data-approval-mode={approvalMode}
				className="bg-foreground/6 flex h-7 min-w-0 shrink-0 items-center overflow-hidden rounded-[9px] p-0.5"
			>
				<PopoverTrigger
					type="button"
					disabled={isTriggerDisabled}
					aria-label="Select agent"
					aria-busy={isCatalogPending || undefined}
					data-qa-id="kilo-agent-selector-trigger"
					className={cn(
						"hover:bg-foreground/7 aria-expanded:bg-foreground/7 focus-visible:ring-ring/50 flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50",
						open && "bg-foreground/7",
					)}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown" || event.key === "ArrowUp") {
							event.preventDefault();
							setOpen(true);
						}
					}}
				>
					{SelectedIcon ? (
						<SelectedIcon
							className="size-3.5 shrink-0"
							style={selected?.color ? { color: selected.color } : undefined}
							aria-hidden="true"
						/>
					) : null}
					<span
						className={cn("truncate font-medium", !selected && "text-muted-foreground font-normal")}
					>
						{selected?.displayName ?? "Select agent"}
					</span>
					<ChevronDownIcon className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />
				</PopoverTrigger>

				<span aria-hidden="true" className="bg-foreground/15 mx-0.5 h-3.5 w-px shrink-0" />

				<button
					type="button"
					disabled={!autoApprove}
					data-qa-id="kilo-approval-selector-trigger"
					aria-label={`Approval mode: ${approvalMode === "auto" ? "Auto" : "Manual"}`}
					title={
						approvalMode === "auto"
							? "Automatically approving tools — click to switch to Manual"
							: "Manually approving tools — click to switch to Auto"
					}
					className="text-muted-foreground hover:bg-foreground/7 hover:text-foreground focus-visible:ring-ring/50 flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50"
					onClick={toggleApproval}
				>
					{approvalMode === "auto" ? (
						<FastForwardIcon className="size-3 shrink-0" aria-hidden="true" />
					) : (
						<HandIcon className="size-3 shrink-0" aria-hidden="true" />
					)}
					<span data-slot="composer-approval-label">
						{approvalMode === "auto" ? "Auto" : "Manual"}
					</span>
				</button>
			</div>

			<PopoverContent
				align="start"
				side="bottom"
				collisionAvoidance={AGENT_POPOVER_COLLISION_AVOIDANCE}
				className="ring-foreground/15 w-[min(100vw,21.5rem)] max-w-[min(100vw,21.5rem)] min-w-0 gap-0 p-0"
				data-qa-id="kilo-agent-selector-content"
			>
				<div
					role="listbox"
					aria-label="Agents"
					tabIndex={0}
					className="flex max-h-64 flex-col gap-0.5 overflow-y-auto p-1.5 outline-none"
					onKeyDown={handleListKeyDown}
				>
					{agents.map((entry, index) => {
						const Icon = entry.icon;
						const isCurrent = entry.name === agent;
						const isHighlighted = index === activeIndex;
						return (
							<button
								key={entry.name}
								type="button"
								role="option"
								aria-selected={isCurrent}
								data-current={isCurrent || undefined}
								data-qa-id={`kilo-agent-selector-item-${entry.name}`}
								className={cn(
									"flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors outline-none",
									isCurrent
										? "bg-primary/10"
										: isHighlighted
											? "bg-accent/80"
											: "hover:bg-accent/80",
								)}
								onMouseEnter={() => setHighlightIndex(index)}
								onClick={() => selectAgent(entry.name)}
							>
								<span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
									<Icon
										className="size-3.5 shrink-0"
										style={entry.color ? { color: entry.color } : undefined}
										aria-hidden="true"
									/>
								</span>
								<span className="flex min-w-0 flex-1 flex-col">
									<span
										className={cn(
											"truncate text-[12.5px] leading-4.5",
											isCurrent ? "font-semibold" : "font-medium",
										)}
									>
										{entry.displayName}
									</span>
									{entry.description ? (
										<span className="text-muted-foreground truncate text-[11px] leading-4">
											{entry.description}
										</span>
									) : null}
								</span>
								{isCurrent ? (
									<span className="text-primary mt-0.5 flex shrink-0 items-center justify-center">
										<CheckIcon className="size-3.5" aria-hidden="true" />
										<span className="sr-only">Current agent</span>
									</span>
								) : null}
							</button>
						);
					})}
				</div>

				<div
					data-qa-id="kilo-approval-selector-content"
					className="bg-muted/35 flex items-center justify-between gap-2.5 border-t px-3 py-2.5"
				>
					<div className="flex min-w-0 flex-col">
						<span className="text-foreground text-xs leading-4 font-medium">Approval</span>
						<span className="text-muted-foreground truncate text-[10.5px] leading-3.5">
							{approvalMode === "auto" ? "Runs tools automatically" : "Ask before edits & shell"}
						</span>
					</div>
					<div
						role="radiogroup"
						aria-label="Approval mode"
						className="bg-muted/85 border-border grid min-w-44 shrink-0 grid-cols-2 rounded-md border p-0.5"
					>
						<button
							type="button"
							role="radio"
							disabled={!autoApprove}
							aria-checked={approvalMode === "manual"}
							data-qa-id="kilo-approval-selector-item-manual"
							className={cn(
								"flex h-6 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-2 text-[11.5px] whitespace-nowrap transition-all outline-none disabled:cursor-not-allowed disabled:opacity-50",
								approvalMode === "manual"
									? "bg-card text-foreground font-semibold shadow-xs"
									: "text-muted-foreground hover:text-foreground font-medium",
							)}
							onClick={() => setApprovalMode("manual")}
						>
							<HandIcon className="size-3 shrink-0" aria-hidden="true" />
							<span>Manual</span>
						</button>
						<button
							type="button"
							role="radio"
							disabled={!autoApprove}
							aria-checked={approvalMode === "auto"}
							data-qa-id="kilo-approval-selector-item-auto"
							className={cn(
								"flex h-6 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-2 text-[11.5px] whitespace-nowrap transition-all outline-none disabled:cursor-not-allowed disabled:opacity-50",
								approvalMode === "auto"
									? "bg-card text-foreground font-semibold shadow-xs"
									: "text-muted-foreground hover:text-foreground font-medium",
							)}
							onClick={() => setApprovalMode("auto")}
						>
							<FastForwardIcon className="size-3 shrink-0" aria-hidden="true" />
							<span>Auto</span>
						</button>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
};

/** kilo.chat's unified agent + approval picker, through its own `composer-action` point. */
export const agentAction: ComposerActionImplementation = {
	kind: "view",
	Component: KiloAgentSelectorView,
};
