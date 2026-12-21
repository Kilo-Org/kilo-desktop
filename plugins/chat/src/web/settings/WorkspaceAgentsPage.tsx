import {
	ArrowUpRightIcon,
	EllipsisIcon,
	MinusIcon,
	PlusIcon,
	RotateCcwIcon,
	SettingsIcon,
	ShieldIcon,
	StarIcon,
	EyeIcon,
	EyeOffIcon,
} from "lucide-react";
import { useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import type { WorkspaceSettingsPageProps } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import { Checkbox } from "@kilo-desktop/ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { FieldError } from "@kilo-desktop/ui/components/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import {
	SettingsPageHeader,
	SettingsSection,
} from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { agentAppearance } from "../selection/agent-catalog";
import { useModelCatalog } from "../selection/composer-selection";
import { ACCESS_LABELS } from "./agent-access";
import { prettyAgentName, type LibraryAgent } from "./agent-library";
import { useWorkspaceAgents, type RepoAgent } from "./useWorkspaceAgents";

const AGENTS_SECTION = "kilo.chat/agents";
const GLOBAL_DEFAULTS_SECTION = "kilo.work-sessions/global-defaults";
const GLOBAL_DEFAULTS_AGENTS = "kilo.work-sessions/global-defaults-agents";

/**
 * Workspace settings → Agents (kilo.work-sessions' `workspace-settings-page`,
 * in place of its placeholder): the agent new sessions start with here, the
 * library agents this workspace uses (and the repo's own), and the global
 * ones (built-in and the organization's), each switchable off here only.
 */
export function WorkspaceAgentsPage({ workspace, onLeave }: WorkspaceSettingsPageProps) {
	const agents = useWorkspaceAgents(workspace);
	const navigation = useDomainObject(Navigation);
	const { catalog } = useModelCatalog();
	const [adding, setAdding] = useState(false);
	const modelName = (id: string | undefined) =>
		id ? (catalog?.models.find((entry) => entry.id === id)?.name ?? id) : undefined;
	const openSettings = navigation
		? (section: string, setting?: string) => {
				onLeave?.();
				void navigation.methods.openSettings({ section, ...(setting ? { setting } : {}) });
			}
		: undefined;
	const added = agents.mine.filter(agents.isOn);
	const selectable = [
		...added,
		...agents.repo.filter((agent) => agents.isOn(agent) && agent.mode !== "subagent"),
		...agents.global.filter(agents.isOn),
	].filter((agent) => agent.mode !== "subagent");
	const orgNames = new Set(agents.organization.map((agent) => agent.name));
	const nameOf = (name: string) =>
		[...agents.mine, ...agents.global, ...agents.repo].find((agent) => agent.name === name)
			?.displayName ?? prettyAgentName(name);

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="workspace-agents">
			<SettingsPageHeader title="Agents" />
			{agents.error ? <FieldError>{agents.error}</FieldError> : null}
			{agents.ready ? (
				<>
					<SummaryCard.Group>
						<DefaultAgentRow
							own={agents.defaults.own}
							inherited={agents.defaults.inherited}
							options={selectable.map((agent) => ({ value: agent.name, label: agent.displayName }))}
							nameOf={nameOf}
							busy={agents.busy}
							onChange={(agent) => void agents.setDefault(agent)}
							onChangeForAll={
								openSettings
									? () => openSettings(GLOBAL_DEFAULTS_SECTION, GLOBAL_DEFAULTS_AGENTS)
									: undefined
							}
						/>
						<SummaryCard.Row className="opacity-60">
							<SummaryCard.Content>
								<SummaryCard.Title>Shared agent board</SummaryCard.Title>
								<SummaryCard.Description>Coming soon</SummaryCard.Description>
							</SummaryCard.Content>
							<SummaryCard.Actions>
								<Switch aria-label="Shared agent board" disabled checked={false} />
							</SummaryCard.Actions>
						</SummaryCard.Row>
					</SummaryCard.Group>

					<SettingsSection
						title="Added to this workspace"
						actions={
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={agents.busy || agents.mine.length === 0}
								onClick={() => setAdding(true)}
							>
								<PlusIcon data-icon="inline-start" aria-hidden />
								Add agents
							</Button>
						}
					>
						<p className="text-muted-foreground -mt-1 px-4 text-xs">
							Agents from your library that this workspace uses. To change one, edit it in Settings
							› Agents.
						</p>
						<ul className={SUMMARY_CARD_SURFACE} data-qa-id="workspace-agents-added">
							{added.length + agents.repo.length === 0 ? (
								<li className="text-muted-foreground px-4 py-3 text-sm">
									None of your agents are in this workspace. Add some with Add agents.
								</li>
							) : null}
							{added.map((agent) => (
								<AddedRow
									key={agent.name}
									name={agent.name}
									displayName={agent.displayName}
									color={agent.color}
									subtitle={[
										"Mine",
										modelName(agent.model),
										agent.mode === "subagent" ? "Helper only" : undefined,
										ACCESS_LABELS[agent.access].toLowerCase(),
									]
										.filter(Boolean)
										.join(" · ")}
									isDefault={agents.effectiveDefault === agent.name}
									canBeDefault={agent.mode !== "subagent"}
									busy={agents.busy}
									onMakeDefault={() => void agents.setDefault(agent.name)}
									onRemove={() => void agents.setEnabled(agent.name, false)}
								/>
							))}
							{agents.repo.map((agent: RepoAgent) => (
								<AddedRow
									key={`repo:${agent.name}`}
									name={agent.name}
									displayName={agent.displayName}
									color={agent.color}
									subtitle="Shared with this repo's team"
									isDefault={agents.effectiveDefault === agent.name}
									canBeDefault={agent.mode !== "subagent"}
									busy={agents.busy}
									onMakeDefault={() => void agents.setDefault(agent.name)}
									onRemove={() => void agents.setEnabled(agent.name, false)}
								/>
							))}
						</ul>
					</SettingsSection>

					<SettingsSection title="Global agents">
						<p className="text-muted-foreground -mt-1 px-4 text-xs">
							Available in every workspace. Manage them in Settings › Agents.
						</p>
						<ul className={SUMMARY_CARD_SURFACE} data-qa-id="workspace-agents-global">
							{agents.global.map((agent) => (
								<GlobalRow
									key={agent.name}
									agent={agent}
									organization={orgNames.has(agent.name)}
									on={agents.isOn(agent)}
									isDefault={agents.effectiveDefault === agent.name}
									busy={agents.busy}
									onMakeDefault={() => void agents.setDefault(agent.name)}
									onSetOn={(on) => void agents.setEnabled(agent.name, on)}
									onManage={openSettings ? () => openSettings(AGENTS_SECTION) : undefined}
								/>
							))}
						</ul>
					</SettingsSection>
				</>
			) : null}
			{adding ? (
				<AddAgentsDialog
					mine={agents.mine}
					isOn={agents.isOn}
					busy={agents.busy}
					onAdd={async (selected, share) => {
						if (await agents.add(selected, share)) setAdding(false);
					}}
					onClose={() => setAdding(false)}
				/>
			) : null}
		</div>
	);
}

function DefaultAgentRow({
	own,
	inherited,
	options,
	nameOf,
	busy,
	onChange,
	onChangeForAll,
}: {
	own: string | null;
	inherited: string | null;
	options: readonly { value: string; label: string }[];
	nameOf(name: string): string;
	busy: boolean;
	onChange(agent: string | null): void;
	onChangeForAll: (() => void) | undefined;
}) {
	const [unlocked, setUnlocked] = useState(false);
	const editable = own !== null || unlocked;
	const value = own ?? inherited ?? "code";
	const items = options.some((option) => option.value === value)
		? options
		: [{ value, label: nameOf(value) }, ...options];
	return (
		<SummaryCard.Row role="group" aria-label="Default agent">
			<SummaryCard.Content>
				<SummaryCard.Title>Default agent</SummaryCard.Title>
				<span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
					{own === null ? (
						<span
							className="border-muted-foreground size-1.5 shrink-0 rounded-full border-[1.5px]"
							aria-hidden
						/>
					) : (
						<span className="bg-info size-1.5 shrink-0 rounded-full" aria-hidden />
					)}
					<span className={cn("truncate", own !== null && "text-info")}>
						{own === null ? `Global: ${nameOf(inherited ?? "code")}` : "Overridden"}
					</span>
					{onChangeForAll ? (
						<>
							<span aria-hidden>·</span>
							<button
								type="button"
								onClick={onChangeForAll}
								className="text-foreground decoration-foreground/30 flex items-center gap-0.5 underline underline-offset-2"
							>
								Change for all
								<ArrowUpRightIcon className="size-3" aria-hidden />
							</button>
						</>
					) : null}
				</span>
			</SummaryCard.Content>
			<SummaryCard.Actions className="gap-3">
				<Select
					value={value}
					items={items}
					disabled={!editable || busy}
					onValueChange={(next) => {
						if (!next) return;
						setUnlocked(false);
						onChange(String(next));
					}}
				>
					<SelectTrigger aria-label="Default agent" className="w-56">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{items.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<span className="flex w-24 justify-end">
					{own !== null ? (
						<Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
							<RotateCcwIcon data-icon="inline-start" aria-hidden />
							Reset
						</Button>
					) : unlocked ? (
						<Button type="button" variant="ghost" size="sm" onClick={() => setUnlocked(false)}>
							Cancel
						</Button>
					) : (
						<Button
							type="button"
							variant="outline"
							size="sm"
							aria-label="Override Default agent"
							onClick={() => setUnlocked(true)}
						>
							Override
						</Button>
					)}
				</span>
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}

function AgentIcon({
	name,
	color,
	organization = false,
}: {
	name: string;
	color: string | undefined;
	organization?: boolean;
}) {
	const appearance = agentAppearance(name, color);
	const Icon = organization ? ShieldIcon : appearance.icon;
	return <Icon aria-hidden style={appearance.color ? { color: appearance.color } : undefined} />;
}

function AddedRow({
	name,
	displayName,
	color,
	subtitle,
	isDefault,
	canBeDefault,
	busy,
	onMakeDefault,
	onRemove,
}: {
	name: string;
	displayName: string;
	color: string | undefined;
	subtitle: string;
	isDefault: boolean;
	canBeDefault: boolean;
	busy: boolean;
	onMakeDefault(): void;
	onRemove(): void;
}) {
	return (
		<li data-qa-id={`workspace-agent-${name}`}>
			<SummaryCard.Row role="group" aria-label={displayName}>
				<SummaryCard.Icon>
					<AgentIcon name={name} color={color} />
				</SummaryCard.Icon>
				<SummaryCard.Content>
					<SummaryCard.Title className="flex items-center gap-2">
						<span className="truncate">{displayName}</span>
						{isDefault ? <DefaultBadge /> : null}
					</SummaryCard.Title>
					<SummaryCard.Description>{subtitle}</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions>
					<DropdownMenu>
						<DropdownMenuTrigger
							render={<Button type="button" variant="ghost" size="icon-sm" disabled={busy} />}
							aria-label={`${displayName} actions`}
						>
							<EllipsisIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-52">
							{!isDefault && canBeDefault ? (
								<DropdownMenuItem onClick={onMakeDefault}>
									<StarIcon />
									Make default agent
								</DropdownMenuItem>
							) : null}
							<DropdownMenuItem variant="destructive" disabled={isDefault} onClick={onRemove}>
								<MinusIcon />
								Remove from workspace
							</DropdownMenuItem>
							{isDefault ? (
								<p className="text-muted-foreground px-2 py-1.5 text-xs">
									Make another agent the default first.
								</p>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</li>
	);
}

function DefaultBadge() {
	return (
		<Badge variant="secondary" className="gap-1">
			<StarIcon className="size-2.5 fill-current" aria-hidden />
			Default
		</Badge>
	);
}

function GlobalRow({
	agent,
	organization,
	on,
	isDefault,
	busy,
	onMakeDefault,
	onSetOn,
	onManage,
}: {
	agent: LibraryAgent;
	organization: boolean;
	on: boolean;
	isDefault: boolean;
	busy: boolean;
	onMakeDefault(): void;
	onSetOn(on: boolean): void;
	onManage: (() => void) | undefined;
}) {
	return (
		<li data-qa-id={`workspace-agent-${agent.name}`} className={cn(!on && "opacity-60")}>
			<div
				role="group"
				aria-label={agent.displayName}
				className="flex h-11 items-center gap-2.5 px-4"
			>
				<span className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4">
					<AgentIcon name={agent.name} color={agent.color} organization={organization} />
				</span>
				<span className="truncate text-sm font-medium">{agent.displayName}</span>
				{isDefault ? <DefaultBadge /> : null}
				<span className="text-muted-foreground truncate text-xs">
					{organization ? "From Anaconda" : "Built-in"}
					{on ? "" : " · Hidden in this workspace"}
				</span>
				<span className="flex-1" />
				<DropdownMenu>
					<DropdownMenuTrigger
						render={<Button type="button" variant="ghost" size="icon-sm" disabled={busy} />}
						aria-label={`${agent.displayName} actions`}
					>
						<EllipsisIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-52">
						{!isDefault && on && agent.mode !== "subagent" ? (
							<DropdownMenuItem onClick={onMakeDefault}>
								<StarIcon />
								Make default agent
							</DropdownMenuItem>
						) : null}
						{on ? (
							<DropdownMenuItem disabled={isDefault} onClick={() => onSetOn(false)}>
								<EyeOffIcon />
								Hide in this workspace
							</DropdownMenuItem>
						) : (
							<DropdownMenuItem onClick={() => onSetOn(true)}>
								<EyeIcon />
								Show in this workspace
							</DropdownMenuItem>
						)}
						{onManage ? (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem onClick={onManage}>
									<SettingsIcon />
									Manage in Settings
									<ArrowUpRightIcon className="ml-auto" />
								</DropdownMenuItem>
							</>
						) : null}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</li>
	);
}

function AddAgentsDialog({
	mine,
	isOn,
	busy,
	onAdd,
	onClose,
}: {
	mine: readonly LibraryAgent[];
	isOn(agent: { name: string }): boolean;
	busy: boolean;
	onAdd(agents: LibraryAgent[], share: boolean): void;
	onClose(): void;
}) {
	const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
	const [share, setShare] = useState(false);
	const picked = mine.filter((agent) => selected.has(agent.name));
	const doesSomething = picked.some((agent) => !isOn(agent)) || (share && picked.length > 0);
	return (
		<Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
			<DialogContent className="sm:max-w-md" data-qa-id="workspace-add-agents">
				<DialogHeader>
					<DialogTitle>Add agents</DialogTitle>
					<DialogDescription>
						Pick agents from your library to use in this workspace.
					</DialogDescription>
				</DialogHeader>
				<ul className="-mx-1 max-h-72 overflow-y-auto">
					{mine.map((agent) => {
						const here = isOn(agent);
						return (
							<li key={agent.name}>
								<label className="hover:bg-state-hover flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2">
									<Checkbox
										aria-label={agent.displayName}
										checked={selected.has(agent.name)}
										onCheckedChange={(checked) =>
											setSelected((current) => {
												const next = new Set(current);
												if (checked === true) next.add(agent.name);
												else next.delete(agent.name);
												return next;
											})
										}
									/>
									<span className="flex size-4 items-center justify-center [&>svg]:size-4">
										<AgentIcon name={agent.name} color={agent.color} />
									</span>
									<span className="min-w-0 flex-1 truncate text-sm">{agent.displayName}</span>
									{here ? (
										<span className="text-muted-foreground text-xs">In this workspace</span>
									) : null}
								</label>
							</li>
						);
					})}
				</ul>
				<label className="flex items-center gap-2 text-sm">
					<Checkbox checked={share} onCheckedChange={(checked) => setShare(checked === true)} />
					Also share with this repo's team
				</label>
				{share ? (
					<p className="text-muted-foreground -mt-2 pl-6 text-xs">
						Saves a copy in the repo's <code className="font-mono">.kilo/agent</code> folder. Commit
						it to share.
					</p>
				) : null}
				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						Cancel
					</Button>
					<Button
						type="button"
						disabled={busy || !doesSomething}
						onClick={() => onAdd(picked, share)}
					>
						{busy ? "Adding…" : "Add"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
