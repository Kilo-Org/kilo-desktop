import {
	BanIcon,
	CircleAlertIcon,
	CopyIcon,
	EllipsisIcon,
	PencilIcon,
	PlusIcon,
	ShieldIcon,
	Trash2Icon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@kilo-desktop/ui/components/alert-dialog";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { FieldError } from "@kilo-desktop/ui/components/field";
import {
	SettingsPageHeader,
	SettingsSection,
} from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { agentAppearance } from "../selection/agent-catalog";
import { useModelCatalog } from "../selection/composer-selection";
import type { AgentLibrary, LibraryAgent } from "./agent-library";
import { AgentPage } from "./AgentPage";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { GlobalDefaultAgent } from "./GlobalDefaultAgent";
import { NewAgentDialog } from "./NewAgentDialog";
import { useAgentLibrary } from "./useAgentLibrary";

type Section = "mine" | "organization" | "builtIn";
/** How an agent is used, as on its row. */
const MODE_LABELS: Record<LibraryAgent["mode"], string> = {
	primary: "Pick in chat",
	subagent: "Helper only",
	all: "Pick or helper",
};

type Dialog = { kind: "new"; copy?: LibraryAgent };

/**
 * Settings → AI → Agents (kilo.shell's `settings-section`): the agents available
 * in every workspace, as Kilo lists them. My agents live in the user's Kilo
 * config folder and can be edited, duplicated and deleted; the organization's
 * can be duplicated; built-ins can be duplicated or turned off in the app.
 */
export function AgentsSettings() {
	const agents = useAgentLibrary();
	const { catalog } = useModelCatalog();
	const [dialog, setDialog] = useState<Dialog | null>(null);
	const [deleting, setDeleting] = useState<LibraryAgent | null>(null);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	/** The agent whose page is open, by name (it may change as Kilo lists it again). */
	const [openName, setOpenName] = useState<string | null>(null);
	const modelName = (id: string | undefined) =>
		id ? (catalog?.models.find((entry) => entry.id === id)?.name ?? id) : undefined;
	const run = (action: () => Promise<void>) => {
		setActionError(null);
		action().catch((error: unknown) =>
			setActionError(error instanceof Error ? error.message : "Something went wrong."),
		);
	};

	const rowsFor = (section: Section, rows: readonly LibraryAgent[]) =>
		rows.map((agent) => (
			<AgentRow
				key={agent.name}
				agent={agent}
				section={section}
				subtitle={[
					modelName(agent.model),
					MODE_LABELS[agent.mode],
					agent.disabled ? undefined : agent.description,
				]
					.filter(Boolean)
					.join(" · ")}
				onOpen={() => setOpenName(agent.name)}
				onDuplicate={() => setDialog({ kind: "new", copy: agent })}
				onDelete={() => confirmDelete(agent)}
				onSetDisabled={(off) => run(() => agents.setDisabled(agent.name, off))}
			/>
		));

	const open = openName && agents.library ? findAgent(agents.library, openName) : undefined;
	const confirmDelete = (agent: LibraryAgent) => {
		setDeleteError(null);
		setDeleting(agent);
	};
	const deleteDialog = (
		<DeleteAgentDialog
			agent={deleting}
			error={deleteError}
			onCancel={() => setDeleting(null)}
			onDelete={(agent) =>
				agents
					.remove(agent.name)
					.then(() => {
						setDeleting(null);
						if (openName === agent.name) setOpenName(null);
					})
					.catch((error: unknown) =>
						setDeleteError(error instanceof Error ? error.message : "Could not delete."),
					)
			}
		/>
	);
	const newAgentDialog =
		dialog?.kind === "new" && agents.library ? (
			<NewAgentDialog
				library={agents.library}
				takenNames={agents.takenNames}
				{...(dialog.copy ? { initialCopy: dialog.copy } : {})}
				onSave={agents.save}
				onShare={agents.shareTo}
				onCreated={(name, message) => {
					setOpenName(name);
					toast.success(message);
				}}
				onClose={() => setDialog(null)}
			/>
		) : null;

	if (open) {
		return (
			<>
				<AgentPage
					key={open.agent.name}
					agent={open.agent}
					section={open.section}
					onBack={() => setOpenName(null)}
					onChange={(changes) => agents.update(open.agent.name, changes)}
					onSetDisabled={(off) => agents.setDisabled(open.agent.name, off)}
					onDuplicate={() => setDialog({ kind: "new", copy: open.agent })}
					onDelete={() => confirmDelete(open.agent)}
				/>
				{newAgentDialog}
				{deleteDialog}
			</>
		);
	}

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="agents-settings">
			<SettingsPageHeader
				actions={
					<Button
						type="button"
						size="sm"
						onClick={() => setDialog({ kind: "new" })}
						data-qa-id="agents-new"
					>
						<PlusIcon data-icon="inline-start" aria-hidden />
						New agent
					</Button>
				}
			/>
			{agents.error ? (
				<Alert variant="destructive">
					<CircleAlertIcon aria-hidden />
					<AlertTitle>Could not read your agents</AlertTitle>
					<AlertDescription>{agents.error.message}</AlertDescription>
				</Alert>
			) : null}
			{actionError ? <FieldError>{actionError}</FieldError> : null}
			{agents.library ? (
				<>
					<GlobalDefaultAgent library={agents.library} />
					<AgentSection title="My agents" description="Saved on this machine. Only you see these.">
						{agents.library.mine.length > 0 ? (
							rowsFor("mine", agents.library.mine)
						) : (
							<li className="text-muted-foreground px-4 py-3 text-sm">
								No agents yet. Create one, or duplicate a built-in agent to start from it.
							</li>
						)}
					</AgentSection>
					{agents.library.organization.length > 0 ? (
						<AgentSection
							title="From Anaconda"
							description="Published by your organization. Duplicate one from its menu to make your own version."
						>
							{rowsFor("organization", agents.library.organization)}
						</AgentSection>
					) : null}
					<AgentSection
						title="Built-in"
						description="Come with Kilo. They can be duplicated or disabled, not deleted."
					>
						{rowsFor("builtIn", agents.library.builtIn)}
					</AgentSection>
				</>
			) : null}

			{newAgentDialog}
			{deleteDialog}
		</div>
	);
}

/** An agent and the section it is listed in. */
function findAgent(library: AgentLibrary, name: string) {
	for (const section of ["mine", "organization", "builtIn"] as const) {
		const agent = library[section].find((entry) => entry.name === name);
		if (agent) return { agent, section };
	}
	return undefined;
}

function DeleteAgentDialog({
	agent,
	error,
	onCancel,
	onDelete,
}: {
	agent: LibraryAgent | null;
	error: string | null;
	onCancel(): void;
	onDelete(agent: LibraryAgent): void;
}) {
	return (
		<AlertDialog open={agent !== null} onOpenChange={(open) => !open && onCancel()}>
			<AlertDialogContent data-qa-id="agents-delete-dialog">
				<AlertDialogHeader>
					<AlertDialogTitle>Delete {agent?.displayName}?</AlertDialogTitle>
					<AlertDialogDescription>
						This removes the agent from your Kilo settings folder, so Kilo in the terminal and VS
						Code lose it too.
					</AlertDialogDescription>
					{error ? <FieldError>{error}</FieldError> : null}
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" onClick={() => agent && onDelete(agent)}>
						Delete
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** A Settings list of agents: the shared section heading, a note, and a filled card (as Settings › Environments). */
function AgentSection({
	title,
	description,
	children,
}: {
	title: string;
	description: string;
	children: ReactNode;
}) {
	return (
		<SettingsSection title={title}>
			<p className="text-muted-foreground -mt-1 px-4 text-xs">{description}</p>
			<ul className={SUMMARY_CARD_SURFACE}>{children}</ul>
		</SettingsSection>
	);
}

function AgentRow({
	agent,
	section,
	subtitle,
	onOpen,
	onDuplicate,
	onDelete,
	onSetDisabled,
}: {
	agent: LibraryAgent;
	section: Section;
	subtitle: string;
	onOpen(): void;
	onDuplicate(): void;
	onDelete(): void;
	onSetDisabled(off: boolean): void;
}) {
	// Same icon and colour as in the chat box's agent picker; the organization's keep their shield.
	const appearance = agentAppearance(agent.name, agent.color);
	const Icon = section === "organization" ? ShieldIcon : appearance.icon;
	// As Settings › Environments: the whole row opens the agent, the ⋯ menu sits above it.
	return (
		<li className="hover:bg-state-hover transition-colors" data-qa-id={`agents-row-${agent.name}`}>
			<SummaryCard.Row
				role="group"
				aria-label={agent.displayName}
				className={cn(agent.disabled && "opacity-60")}
			>
				<SummaryCard.Button
					className="focus-visible:ring-ring/50 rounded-md outline-none focus-visible:ring-[3px]"
					aria-label={`Open ${agent.displayName}`}
					onClick={onOpen}
				>
					<SummaryCard.Icon style={appearance.color ? { color: appearance.color } : undefined}>
						<Icon aria-hidden />
					</SummaryCard.Icon>
					<SummaryCard.Content>
						<SummaryCard.Title className="flex items-center gap-2">
							<span className="truncate">{agent.displayName}</span>
							{agent.disabled ? <Badge variant="secondary">Disabled</Badge> : null}
							{agent.hidden && !agent.disabled ? <Badge variant="outline">Hidden</Badge> : null}
						</SummaryCard.Title>
						{subtitle ? (
							<SummaryCard.Description title={subtitle}>{subtitle}</SummaryCard.Description>
						) : null}
					</SummaryCard.Content>
				</SummaryCard.Button>
				<SummaryCard.Actions>
					<DropdownMenu>
						<DropdownMenuTrigger
							render={<Button type="button" variant="ghost" size="icon-sm" />}
							aria-label={`${agent.displayName} actions`}
						>
							<EllipsisIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-40">
							{section === "mine" ? (
								<DropdownMenuItem onClick={onOpen}>
									<PencilIcon />
									Edit
								</DropdownMenuItem>
							) : null}
							{agent.disabled ? null : (
								<DropdownMenuItem onClick={onDuplicate}>
									<CopyIcon />
									Duplicate
								</DropdownMenuItem>
							)}
							{section === "mine" ? (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem variant="destructive" onClick={onDelete}>
										<Trash2Icon />
										Delete…
									</DropdownMenuItem>
								</>
							) : null}
							{section === "builtIn" ? (
								<>
									{agent.disabled ? null : <DropdownMenuSeparator />}
									<Tooltip>
										<TooltipTrigger
											render={<DropdownMenuItem onClick={() => onSetDisabled(!agent.disabled)} />}
										>
											<BanIcon />
											{agent.disabled ? "Enable" : "Disable"}
										</TooltipTrigger>
										<TooltipContent role="tooltip" side="right">
											{agent.disabled
												? "Makes this agent available in all workspaces."
												: "Hides this agent in all workspaces."}{" "}
											Kilo will restart to apply the change.
										</TooltipContent>
									</Tooltip>
								</>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</li>
	);
}
