import { FolderIcon, MessageSquareIcon, RefreshCwIcon, UserCogIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { SUMMARY_CARD_FILL } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

export interface WorkspaceOption {
	readonly id: string;
	readonly label: string;
	readonly directory: string;
}

export interface ChatOption {
	readonly id: string;
	readonly title: string;
	readonly directory: string | null;
}

const NONE_VALUE = "__none__";

interface ScopeBarProps {
	readonly workspaces: readonly WorkspaceOption[];
	readonly selectedDirectory: string | null;
	readonly onSelectDirectory: (directory: string | null) => void;
	readonly chats: readonly ChatOption[];
	readonly selectedChatId: string | null;
	readonly onSelectChatId: (chatId: string | null) => void;
	readonly agents: readonly string[];
	readonly selectedAgent: string;
	readonly onSelectAgent: (agent: string) => void;
	readonly loading: boolean;
	readonly onRefresh: () => void;
}

export function ScopeBar({
	workspaces,
	selectedDirectory,
	onSelectDirectory,
	chats,
	selectedChatId,
	onSelectChatId,
	agents,
	selectedAgent,
	onSelectAgent,
	loading,
	onRefresh,
}: ScopeBarProps) {
	const workspaceLabel =
		workspaces.find((ws) => ws.directory === selectedDirectory)?.label ?? "None (global only)";
	const chatLabel = chats.find((chat) => chat.id === selectedChatId)?.title ?? "None";

	return (
		<div
			className={cn(SUMMARY_CARD_FILL, "flex flex-wrap items-end gap-3 rounded-lg px-4 py-3")}
			data-qa-id="config-explorer-scope-bar"
		>
			<div className="flex min-w-[180px] flex-1 flex-col gap-1">
				<span className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
					<FolderIcon className="size-3.5" aria-hidden="true" />
					Workspace folder
				</span>
				<Select
					value={selectedDirectory ?? NONE_VALUE}
					onValueChange={(value) =>
						onSelectDirectory(!value || value === NONE_VALUE ? null : value)
					}
				>
					<SelectTrigger
						size="sm"
						className="w-full"
						aria-label="Workspace folder"
						data-qa-id="config-explorer-workspace-select"
					>
						<SelectValue>{workspaceLabel}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={NONE_VALUE}>None (global only)</SelectItem>
						{workspaces.map((ws) => (
							<SelectItem key={ws.id} value={ws.directory}>
								<span className="truncate">{ws.label}</span>
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<div className="flex min-w-[180px] flex-1 flex-col gap-1">
				<span className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
					<MessageSquareIcon className="size-3.5" aria-hidden="true" />
					Chat (session.permission)
				</span>
				<Select
					value={selectedChatId ?? NONE_VALUE}
					onValueChange={(value) => onSelectChatId(!value || value === NONE_VALUE ? null : value)}
				>
					<SelectTrigger
						size="sm"
						className="w-full"
						aria-label="Chat session"
						data-qa-id="config-explorer-chat-select"
					>
						<SelectValue>{chatLabel}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={NONE_VALUE}>None</SelectItem>
						{chats.map((chat) => (
							<SelectItem key={chat.id} value={chat.id}>
								<span className="truncate">{chat.title}</span>
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<div className="flex min-w-[130px] flex-col gap-1">
				<span className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
					<UserCogIcon className="size-3.5" aria-hidden="true" />
					Agent
				</span>
				<Select
					value={selectedAgent}
					onValueChange={(value) => {
						if (value) onSelectAgent(value);
					}}
				>
					<SelectTrigger
						size="sm"
						className="w-full"
						aria-label="Agent"
						data-qa-id="config-explorer-agent-select"
					>
						<SelectValue>{selectedAgent}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{agents.map((agent) => (
							<SelectItem key={agent} value={agent}>
								{agent}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={loading}
				onClick={onRefresh}
				data-qa-id="config-explorer-refresh"
			>
				<RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
				Refresh
			</Button>
		</div>
	);
}
