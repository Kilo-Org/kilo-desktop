import { FolderIcon, FolderXIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { Workspace } from "@kilo-desktop/plugin-work-sessions/contracts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { workspaceGlyphColor } from "@kilo-desktop/ui/components/workspace-picker";
import { cn } from "@kilo-desktop/ui/lib/utils";

export function WorkspaceIcon({
	workspace,
	className,
}: {
	readonly workspace: Workspace;
	readonly className?: string;
}) {
	const color = workspaceGlyphColor(workspace.color);
	return (
		<FolderIcon
			aria-hidden
			className={cn(!color && "text-muted-foreground", className)}
			{...(color ? { color } : {})}
		/>
	);
}

/** A workspace by icon and name, or that there is none. */
export function WorkspaceLabel({ workspace }: { readonly workspace: Workspace | undefined }) {
	return (
		<>
			{workspace ? <WorkspaceIcon workspace={workspace} /> : <FolderXIcon aria-hidden />}
			<span className="truncate">{workspace?.name ?? "No workspace"}</span>
		</>
	);
}

/** Picks where a task's session starts: a workspace, or none. */
export function WorkspaceMenu({
	workspaces,
	selected,
	onSelect,
	trigger,
	children,
	align = "end",
}: {
	readonly workspaces: readonly Workspace[];
	readonly selected: string | null;
	readonly onSelect: (workspaceId: string | null) => void;
	readonly trigger: ReactElement;
	readonly children: ReactNode;
	readonly align?: "start" | "end";
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={trigger}>{children}</DropdownMenuTrigger>
			<DropdownMenuContent align={align}>
				<DropdownMenuRadioGroup value={selected} onValueChange={onSelect}>
					<DropdownMenuRadioItem value={null} closeOnClick>
						<FolderXIcon aria-hidden />
						No workspace
					</DropdownMenuRadioItem>
					{workspaces.map((workspace) => (
						<DropdownMenuRadioItem key={workspace.id} value={workspace.id} closeOnClick>
							<WorkspaceIcon workspace={workspace} />
							<span className="truncate">{workspace.name}</span>
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
