import { useState } from "react";
import {
	ArrowLeftIcon,
	CheckIcon,
	CircleAlertIcon,
	CopyIcon,
	ExternalLinkIcon,
	MessageSquareIcon,
	WrenchIcon,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";

import { mcpRuntime } from "../contracts/runtimes";
import type { MissingMcpCommand } from "../contracts/index";
import {
	marketplaceQueryOptions,
	useCopyText,
	useMarketplace,
	useOpenExternal,
	useStartNewChat,
} from "./marketplace";
import { fixMissingCommandPrompt, installAdvice, missingCommandMessage } from "./mcp-commands";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import {
	SettingsPageHeader,
	useSettingsBreadcrumbs,
} from "@kilo-desktop/ui/components/settings-page-header";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

const COPIED_FEEDBACK_MS = 2000;

/** Whether `command` is missing from the PATH Kilo spawns MCPs with, plus how to install it here. */
export function useMissingCommand(command: string | undefined): MissingMcpCommand | undefined {
	const client = useMarketplace();
	const check = useQuery({
		...marketplaceQueryOptions(client, "checkCommands", { commands: command ? [command] : [] }),
		enabled: command !== undefined,
	});
	return check.data?.missing.find((entry) => entry.command === command);
}

/**
 * Install-view warning for a method whose launch command is missing:
 * copyable install commands for this OS, the runtime's installation guide, and
 * a Fix-in-chat draft when kilo.chat is loaded. Nothing runs without the user.
 */
export function MissingCommandAlert({
	missing,
	onFixInChat,
}: {
	missing: MissingMcpCommand;
	/** Runs before the chat opens, e.g. to close the view that would otherwise cover it. */
	onFixInChat: () => void;
}) {
	return (
		<Alert variant="destructive" data-qa-id="marketplace-install-missing-command">
			<CircleAlertIcon aria-hidden="true" />
			<AlertTitle>This MCP server won't start yet</AlertTitle>
			<AlertDescription>{missingCommandMessage(missing.command)}</AlertDescription>
			<div className="col-start-2 mt-2 grid min-w-0 gap-2">
				<InstallCommandList commands={missing.installCommands} />
				<div className="flex flex-wrap gap-1.5">
					<MissingCommandActions command={missing.command} onFixInChat={onFixInChat} />
				</div>
			</div>
		</Alert>
	);
}

/**
 * "Fix" trigger for an installed MCP location whose launch command is missing.
 */
export function MissingCommandFixButton({ qaId, onClick }: { qaId: string; onClick: () => void }) {
	return (
		<Button
			type="button"
			variant="destructive"
			size="xs"
			className="shrink-0"
			onClick={onClick}
			data-qa-id={qaId}
		>
			<WrenchIcon data-icon="inline-start" aria-hidden />
			Fix
		</Button>
	);
}

/**
 * Settings → Agent Behavior → Fix <command>: a drill-down page explaining how
 * to install a missing MCP launch command, instead of a dialog over Settings.
 */
export function MissingCommandView({ command, onBack }: { command: string; onBack: () => void }) {
	const installCommands = useMissingCommand(command)?.installCommands ?? [];
	useSettingsBreadcrumbs([{ label: `Fix ${command}` }], { onSectionSelect: onBack });

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="marketplace-missing-command-page">
			<SettingsPageHeader
				title={`${command} was not found`}
				description={`Kilo Desktop needs ${command} to start this MCP server. ${installAdvice(command)}`}
				leading={
					<Tooltip>
						<TooltipTrigger
							render={
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label="Back to Agent Behavior"
									onClick={onBack}
									className="-mx-1.5 -my-0.5"
									data-qa-id="marketplace-missing-command-back"
								/>
							}
						>
							<ArrowLeftIcon />
						</TooltipTrigger>
						<TooltipContent>Back to Agent Behavior</TooltipContent>
					</Tooltip>
				}
			/>

			<div className="border-border bg-card flex min-w-0 flex-col gap-4 rounded-lg border p-4">
				{installCommands.length > 0 ? (
					<div className="grid min-w-0 gap-2">
						<p className="text-muted-foreground text-sm">Run this in a terminal:</p>
						<InstallCommandList commands={installCommands} />
					</div>
				) : null}
				<div className="flex flex-wrap items-center justify-end gap-2">
					<Button type="button" variant="outline" onClick={onBack}>
						Close
					</Button>
					<MissingCommandActions command={command} size="default" onFixInChat={onBack} />
				</div>
			</div>
		</div>
	);
}

function MissingCommandActions({
	command,
	size = "xs",
	onFixInChat,
}: {
	command: string;
	size?: "xs" | "default";
	onFixInChat: () => void;
}) {
	const openExternal = useOpenExternal();
	const startNewChat = useStartNewChat();
	const runtime = mcpRuntime(command);

	return (
		<>
			{runtime ? (
				<ExternalLink
					href={runtime.installUrl}
					onOpen={openExternal}
					className={buttonVariants({ variant: "outline", size })}
				>
					Installation
					<ExternalLinkIcon data-icon="inline-end" aria-hidden />
				</ExternalLink>
			) : null}
			{startNewChat ? (
				<Button
					type="button"
					variant={size === "default" ? "default" : "outline"}
					size={size}
					onClick={() => {
						onFixInChat();
						startNewChat(fixMissingCommandPrompt(command));
					}}
				>
					<MessageSquareIcon data-icon="inline-start" aria-hidden />
					Fix in chat
				</Button>
			) : null}
		</>
	);
}

function InstallCommandList({ commands }: { commands: readonly string[] }) {
	return commands.map((command) => <InstallCommand key={command} command={command} />);
}

function InstallCommand({ command }: { command: string }) {
	const copyText = useCopyText();
	const [copied, setCopied] = useState(false);
	const copy = () => {
		void copyText(command).then(
			() => {
				setCopied(true);
				setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
			},
			() => undefined,
		);
	};

	return (
		<div className="bg-muted/50 text-foreground flex min-w-0 items-center gap-1 rounded-md border py-1 pr-1 pl-2">
			<code className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]">{command}</code>
			<Tooltip>
				<TooltipTrigger
					render={
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label={copied ? "Copied" : `Copy ${command}`}
							onClick={copy}
						/>
					}
				>
					{copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
				</TooltipTrigger>
				<TooltipContent>{copied ? "Copied" : "Copy command"}</TooltipContent>
			</Tooltip>
		</div>
	);
}
