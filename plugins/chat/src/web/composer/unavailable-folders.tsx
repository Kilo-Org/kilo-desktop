import { TriangleAlertIcon } from "lucide-react";
import type { FC } from "react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";
import { EDIT_WORKSPACE_COMMAND, Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

import type { ComposerActionImplementation, ComposerContext } from "../../contracts";

const selectState = (state: DomainObjectState<typeof Workspaces>) => state;

function useWorkspaceWithUnavailableFolders(workspaceId: string | null) {
	const state = useDomainObjectState(Workspaces, selectState);
	if (!workspaceId || !state) return undefined;
	const unavailable = new Set(state.unavailableFolderIds);
	const workspace = state.workspaces.find((candidate) => candidate.id === workspaceId);
	if (!workspace) return undefined;
	const unavailableCount = workspace.folders.filter((folder) => unavailable.has(folder.id)).length;
	return unavailableCount > 0 ? { workspace, unavailableCount } : undefined;
}

/**
 * Compact warning icon beside the chat's workspace in the in-session footer
 * when kilo.work-sessions can't find some of its folders; opens workspace
 * settings to fix them.
 */
const UnavailableFoldersFooterIndicator: FC<ComposerContext> = ({ workspaceId }) => {
	const kernel = useKernel();
	const issue = useWorkspaceWithUnavailableFolders(workspaceId);
	if (!issue) return null;
	const { workspace } = issue;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className="text-warning shrink-0"
						aria-label={`${workspace.name} has unavailable folders`}
						data-qa-id="kilo-composer-unavailable-folders"
						onClick={() =>
							void kernel.commands
								.execute(EDIT_WORKSPACE_COMMAND, { workspaceId: workspace.id })
								.catch(() => undefined)
						}
					/>
				}
			>
				<TriangleAlertIcon aria-hidden="true" />
			</TooltipTrigger>
			<TooltipContent>
				Some workspace folders are unavailable. Open workspace settings to fix them.
			</TooltipContent>
		</Tooltip>
	);
};

/**
 * Full-width warning banner in the New Session composer's tucked draft footer
 * when kilo.work-sessions can't find some of the active workspace's folders.
 */
const UnavailableFoldersDraftIndicator: FC<ComposerContext> = ({ workspaceId }) => {
	const kernel = useKernel();
	const issue = useWorkspaceWithUnavailableFolders(workspaceId);
	if (!issue) return null;
	const { workspace, unavailableCount } = issue;
	const summary =
		unavailableCount === 1
			? "1 workspace folder is unavailable."
			: `${unavailableCount} workspace folders are unavailable.`;
	return (
		<div
			data-qa-id="kilo-composer-unavailable-folders"
			className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2 text-xs"
		>
			<span className="text-muted-foreground flex min-w-0 items-center gap-1.5">
				<TriangleAlertIcon aria-hidden="true" className="text-warning size-3.5 shrink-0" />
				<span className="truncate">{summary}</span>
			</span>
			<Button
				type="button"
				variant="ghost"
				size="xs"
				className="text-foreground shrink-0"
				onClick={() =>
					void kernel.commands
						.execute(EDIT_WORKSPACE_COMMAND, { workspaceId: workspace.id })
						.catch(() => undefined)
				}
			>
				Open workspace settings
			</Button>
		</div>
	);
};

export const unavailableFoldersFooterAction: ComposerActionImplementation = {
	kind: "view",
	Component: UnavailableFoldersFooterIndicator,
};

export const unavailableFoldersDraftAction: ComposerActionImplementation = {
	kind: "view",
	Component: UnavailableFoldersDraftIndicator,
};
