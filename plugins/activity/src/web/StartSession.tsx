import { ChevronDownIcon, FolderIcon, FolderXIcon } from "lucide-react";
import { useState } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Composer } from "@kilo-desktop/plugin-chat/contracts";
import { type Workspace, Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { ButtonGroup } from "@kilo-desktop/ui/components/button-group";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { workspaceGlyphColor } from "@kilo-desktop/ui/components/workspace-picker";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { type Card, Tasks } from "../contracts";
import { slackPlainText } from "./slack-text";

function sessionPrompt({ action, title, why, evidence, message }: Card) {
	const links = evidence.flatMap((item) =>
		item.source === "slack" && item.linkedJiraUrl ? [item.url, item.linkedJiraUrl] : [item.url],
	);
	return [
		`Help me with this task: ${title}`,
		`Goal: ${action}`,
		...(message
			? [
					`Slack message from ${message.author} (${message.direct ? "direct message" : `#${message.conversation}`}):\n${slackPlainText(message.text).replace(/^/gm, "> ")}`,
				]
			: []),
		...(why ? [`Context, written to me: ${why}`] : []),
		`Sources:\n${[...new Set(links)].map((url) => `- ${url}`).join("\n")}`,
	].join("\n\n");
}

function WorkspaceIcon({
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

function WorkspaceMenu({
	card,
	workspaces,
	selected,
	disabled,
}: {
	readonly card: Card;
	readonly workspaces: readonly Workspace[];
	readonly selected: string | null;
	readonly disabled: boolean;
}) {
	const tasks = useDomainObject(Tasks);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						size="icon-sm"
						variant="outline"
						aria-label="Choose workspace"
						disabled={disabled}
						data-qa-id={`activity-workspace-${card.id}`}
					/>
				}
			>
				<ChevronDownIcon aria-hidden />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuRadioGroup
					value={selected}
					onValueChange={(workspaceId: string | null) =>
						void tasks?.methods.setWorkspace({ id: card.id, workspaceId }).catch(() => {})
					}
				>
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

/**
 * Drafts the task in a new session. The text comes from other people's messages,
 * so the person reviews and sends it: Activity never prompts an agent with tools itself.
 */
export function StartSession({ card }: { readonly card: Card }) {
	const composer = useDomainObject(Composer);
	const workspaces = useDomainObjectState(Workspaces, (state) => state.workspaces) ?? [];
	const [status, setStatus] = useState<"idle" | "starting" | "failed">("idle");
	if (!composer) return null;
	const starting = status === "starting";
	const workspace = workspaces.find(({ id }) => id === card.workspaceId);
	const workspaceId = workspace?.id ?? null;
	const label = workspace ? `${card.action} in ${workspace.name}` : card.action;
	const start = () => {
		setStatus("starting");
		composer.methods.startChat({ text: sessionPrompt(card), workspaceId }).then(
			() => setStatus("idle"),
			() => setStatus("failed"),
		);
	};
	return (
		<div className="flex flex-wrap items-center gap-2">
			<ButtonGroup aria-label="Start session" className="max-w-full">
				<Button
					size="sm"
					variant="outline"
					className="min-w-0 shrink font-normal"
					title={label}
					disabled={starting}
					data-qa-id={`activity-start-${card.id}`}
					onClick={start}
				>
					{starting && <Spinner aria-hidden />}
					<span className="truncate">
						{card.action}
						{workspace && (
							<>
								<span className="text-muted-foreground"> in </span>
								<WorkspaceIcon
									workspace={workspace}
									className="mr-0.5 ml-1 inline align-[-0.15em]"
								/>{" "}
								<span className="text-foreground font-semibold">{workspace.name}</span>
							</>
						)}
					</span>
				</Button>
				{workspaces.length > 0 && (
					<WorkspaceMenu
						card={card}
						workspaces={workspaces}
						selected={workspaceId}
						disabled={starting}
					/>
				)}
			</ButtonGroup>
			{status === "failed" && (
				<p role="alert" className="text-destructive text-xs">
					Could not start a session. Try again.
				</p>
			)}
		</div>
	);
}
