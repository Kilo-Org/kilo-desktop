import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, ChevronDownIcon, FolderIcon, RotateCcwIcon } from "lucide-react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import {
	WORKSPACE_DIALOGS_KEY,
	WorkspaceConfig,
	Workspaces,
	type WorkspacesState,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { SettingsSection } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";

import { prettyAgentName, type AgentLibrary } from "./agent-library";
import { KILO_DEFAULT_AGENT } from "./useWorkspaceAgents";

const selectWorkspaces = (state: WorkspacesState) => state.workspaces;

/**
 * Settings → AI → Agents: the agent every workspace starts sessions with
 * (`default_agent` in the global kilo.json) and which workspaces choose their
 * own, each opening that workspace's Agents page.
 */
export function GlobalDefaultAgent({ library }: { library: AgentLibrary }) {
	const config = useDomainObject(WorkspaceConfig);
	const navigation = useDomainObject(Navigation);
	const workspaces = useDomainObjectState(Workspaces, selectWorkspaces) ?? [];
	const queryClient = useQueryClient();
	const queryKey = ["kilo.chat", "global-default-agent"];
	const read = useQuery({
		queryKey,
		enabled: Boolean(config),
		retry: false,
		queryFn: async () => {
			const [value, overrides] = await Promise.all([
				config!.methods.defaultAgent({ workspaceId: null }),
				config!.methods.globalOverrides({}),
			]);
			return { own: value.own, overrides: overrides.overrides.defaultAgent };
		},
	});
	const save = useMutation({
		mutationFn: (agent: string | null) =>
			config!.methods.setDefaultAgent({ workspaceId: null, agent }),
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey }),
				queryClient.invalidateQueries({ queryKey: ["kilo.chat", "workspace-agents"] }),
			]),
	});
	if (!read.data) return null;
	const agents = [
		...library.builtIn.filter((agent) => !agent.disabled),
		...library.organization,
		...library.mine,
	];
	const nameOf = (name: string) =>
		agents.find((agent) => agent.name === name)?.displayName ?? prettyAgentName(name);
	const value = read.data.own ?? KILO_DEFAULT_AGENT;
	const items = agents
		.filter((agent) => agent.mode !== "subagent")
		.map((agent) => ({ value: agent.name, label: agent.displayName }));
	if (!items.some((item) => item.value === value)) items.unshift({ value, label: nameOf(value) });
	const overrides = read.data.overrides.flatMap((entry) => {
		const workspace = workspaces.find((candidate) => candidate.id === entry.workspaceId);
		return workspace ? [{ workspace, value: entry.value }] : [];
	});
	const openWorkspace = navigation
		? async (workspaceId: string) => {
				await navigation.methods.goHome({});
				await navigation.methods.openDialog({
					dialog: WORKSPACE_DIALOGS_KEY,
					input: { mode: "edit", workspaceId, page: "agents" },
				});
			}
		: undefined;

	return (
		<SettingsSection title="Default agent">
			<SummaryCard.Group>
				<SummaryCard.Row role="group" aria-label="Default agent">
					<SummaryCard.Content>
						<SummaryCard.Title>Default agent</SummaryCard.Title>
						<SummaryCard.Description>
							{read.data.own
								? "New sessions start with this agent"
								: "Not set, so Kilo starts with Code"}
						</SummaryCard.Description>
					</SummaryCard.Content>
					<SummaryCard.Actions className="gap-3">
						{read.data.own ? (
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label="Use Kilo's default agent"
								onClick={() => save.mutate(null)}
							>
								<RotateCcwIcon />
							</Button>
						) : null}
						<Select
							value={value}
							items={items}
							disabled={save.isPending}
							onValueChange={(next) => next && save.mutate(String(next))}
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
						<span className="flex w-32 justify-end">
							{overrides.length === 0 ? (
								<span className="text-muted-foreground text-xs">Used by all</span>
							) : (
								<Popover>
									<PopoverTrigger className="bg-info/10 text-info hover:bg-info/15 flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap">
										Overridden in {overrides.length}
										<ChevronDownIcon className="size-3" aria-hidden />
									</PopoverTrigger>
									<PopoverContent align="end" className="w-72 p-1">
										<ul>
											{overrides.map(({ workspace, value: own }) => (
												<li key={workspace.id}>
													<button
														type="button"
														disabled={!openWorkspace}
														onClick={() => void openWorkspace?.(workspace.id)}
														className="hover:bg-state-hover flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]"
													>
														<FolderIcon
															className="size-3.5 shrink-0"
															style={workspace.color ? { color: workspace.color } : undefined}
															aria-hidden
														/>
														<span className="min-w-0 flex-1 truncate">{workspace.name}</span>
														<span className="text-muted-foreground text-xs">{nameOf(own)}</span>
														<ArrowUpRightIcon
															className="text-muted-foreground size-3"
															aria-hidden
														/>
													</button>
												</li>
											))}
										</ul>
									</PopoverContent>
								</Popover>
							)}
						</span>
					</SummaryCard.Actions>
				</SummaryCard.Row>
			</SummaryCard.Group>
		</SettingsSection>
	);
}
