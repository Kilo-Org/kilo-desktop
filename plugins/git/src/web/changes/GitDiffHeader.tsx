import {
	ListChevronsDownUpIcon,
	ListChevronsUpDownIcon,
	PanelRightCloseIcon,
	PanelRightOpenIcon,
	TriangleAlertIcon,
} from "lucide-react";

import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Button } from "@kilo-desktop/ui/components/button";
import { ToggleGroup, ToggleGroupItem } from "@kilo-desktop/ui/components/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

import type { DiffMode } from "../../contracts";
import { DiffSettingsMenu } from "./DiffSettingsMenu";

interface GitDiffHeaderProps {
	readonly addedLines: number;
	readonly collapseMode: "expanded" | "collapsed";
	readonly deletedLines: number;
	readonly diffBaseRef: string | null;
	readonly fileCount: number;
	readonly loading: boolean;
	readonly mode: DiffMode;
	readonly onModeChange: (mode: DiffMode) => void;
	readonly onToggleCollapseMode: () => void;
	readonly onToggleTreeCollapsed: () => void;
	/**
	 * Why the latest refresh failed while the last result stays on screen.
	 * The sidebar's refresh button is the retry.
	 */
	readonly refreshError: string | null;
	readonly treeCollapsed: boolean;
}

/**
 * Toolbar atop the diff column. Relies on the shell-level `TooltipProvider`
 * (`AppSidebarLayout`) instead of a local one — same as kilo.shell's top bar.
 */
export function GitDiffHeader({
	addedLines,
	collapseMode,
	deletedLines,
	diffBaseRef,
	fileCount,
	loading,
	mode,
	onModeChange,
	onToggleCollapseMode,
	onToggleTreeCollapsed,
	refreshError,
	treeCollapsed,
}: GitDiffHeaderProps) {
	return (
		<div className="flex h-10 shrink-0 items-center gap-2 px-2" data-qa-id="git-diff-header">
			<div className="text-muted-foreground flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-xs">
				<ToggleGroup
					aria-label="Diff mode"
					className="shrink-0"
					data-qa-id="git-diff-mode-toggle"
					onValueChange={(value) => {
						const next = value[0];
						if (next === "uncommitted" || next === "committed") onModeChange(next);
					}}
					size="sm"
					spacing={0}
					value={[mode]}
					variant="outline"
				>
					<ToggleGroupItem data-qa-id="git-diff-mode-uncommitted" value="uncommitted">
						Uncommitted
					</ToggleGroupItem>
					<ToggleGroupItem data-qa-id="git-diff-mode-committed" value="committed">
						Committed
					</ToggleGroupItem>
				</ToggleGroup>
				{mode === "committed" && diffBaseRef != null ? (
					<span
						className="text-muted-foreground min-w-0 truncate"
						data-qa-id="git-diff-base-ref"
						title={`Comparing against ${diffBaseRef}`}
					>
						vs {diffBaseRef}
					</span>
				) : null}
				{refreshError != null ? (
					<Tooltip>
						<TooltipTrigger
							render={
								<span
									aria-label="Couldn't refresh changes"
									className="text-warning inline-flex shrink-0"
									data-qa-id="git-diff-refresh-error"
									role="img"
									tabIndex={0}
								/>
							}
						>
							<TriangleAlertIcon aria-hidden="true" className="size-3.5" />
						</TooltipTrigger>
						<TooltipContent side="bottom">
							Showing the last loaded changes. {refreshError}
						</TooltipContent>
					</Tooltip>
				) : null}
				{fileCount > 0 ? (
					<span
						data-qa-id="git-diff-stats"
						title={`${fileCount} ${fileCount === 1 ? "file" : "files"} (+${addedLines} −${deletedLines})`}
						className="min-w-0 truncate tabular-nums"
					>
						<span>
							{fileCount} {fileCount === 1 ? "file" : "files"}
						</span>
						<span className="text-success ml-2">+{addedLines}</span>
						<span className="text-destructive ml-1">−{deletedLines}</span>
					</span>
				) : loading ? (
					<span className="min-w-0 truncate">Loading changes…</span>
				) : null}
				{loading ? <Spinner className="size-3.5 shrink-0" data-qa-id="git-diff-loading" /> : null}
			</div>
			<div className="flex shrink-0 items-center gap-1">
				<Tooltip>
					<TooltipTrigger
						render={
							<Button
								aria-label={collapseMode === "expanded" ? "Collapse all files" : "Expand all files"}
								data-qa-id="git-diff-collapse-all"
								onClick={onToggleCollapseMode}
								size="icon-sm"
								variant="ghost"
							/>
						}
					>
						{collapseMode === "expanded" ? <ListChevronsDownUpIcon /> : <ListChevronsUpDownIcon />}
					</TooltipTrigger>
					<TooltipContent side="bottom">
						{collapseMode === "expanded" ? "Collapse all files" : "Expand all files"}
					</TooltipContent>
				</Tooltip>
				<DiffSettingsMenu />
				<Tooltip>
					<TooltipTrigger
						render={
							<Button
								aria-label={treeCollapsed ? "Show file tree" : "Hide file tree"}
								aria-pressed={treeCollapsed}
								data-qa-id="git-diff-tree-toggle"
								onClick={onToggleTreeCollapsed}
								size="icon-sm"
								variant="ghost"
							/>
						}
					>
						{treeCollapsed ? <PanelRightOpenIcon /> : <PanelRightCloseIcon />}
					</TooltipTrigger>
					<TooltipContent side="bottom">
						{treeCollapsed ? "Show file tree" : "Hide file tree"}
					</TooltipContent>
				</Tooltip>
			</div>
		</div>
	);
}
