import { ArrowUpRightIcon, ChevronDownIcon, FolderIcon } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";

import type { Override } from "./useGlobalDefaults";

const showValue = (value: string) => value;

/**
 * Beside a Global Default: "Used by all", or "<verb> in N" opening the list
 * of workspaces with their own value; each opens that workspace's settings.
 */
export function OverridesBadge({
	overrides,
	verb = "Overridden",
	pageTitle,
	nameOf = showValue,
	onOpen,
}: {
	overrides: readonly Override[];
	verb?: string;
	/** The workspace settings page the setting is on, e.g. "Models". */
	pageTitle: string;
	nameOf?: (value: string) => string;
	onOpen: ((workspaceId: string) => void) | undefined;
}) {
	if (overrides.length === 0) {
		return (
			<span className="text-muted-foreground shrink-0 text-xs whitespace-nowrap">Used by all</span>
		);
	}
	return (
		<Popover>
			<PopoverTrigger
				data-qa-id="global-default-overrides"
				className="bg-info/10 text-info hover:bg-info/15 flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors"
			>
				{verb} in {overrides.length}
				<ChevronDownIcon className="size-3" aria-hidden />
			</PopoverTrigger>
			<PopoverContent align="end" className="w-72 p-1">
				<ul>
					{overrides.map((override) => (
						<li key={override.workspaceId}>
							<button
								type="button"
								disabled={!onOpen}
								onClick={() => onOpen?.(override.workspaceId)}
								className="hover:bg-state-hover flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]"
							>
								<FolderIcon
									className="size-3.5 shrink-0"
									style={override.color ? { color: override.color } : undefined}
									aria-hidden
								/>
								<span className="min-w-0 flex-1 truncate">{override.name}</span>
								<span className="text-muted-foreground max-w-28 truncate text-xs">
									{nameOf(override.value)}
								</span>
								<ArrowUpRightIcon className="text-muted-foreground size-3 shrink-0" aria-hidden />
							</button>
						</li>
					))}
				</ul>
				<p className="text-muted-foreground border-border-subtle mt-1 border-t px-2 pt-2 pb-1 text-xs">
					Opens that workspace's settings on {pageTitle}
				</p>
			</PopoverContent>
		</Popover>
	);
}
