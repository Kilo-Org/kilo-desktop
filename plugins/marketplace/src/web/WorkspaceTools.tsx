import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, CommandIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import {
	WorkspaceConfig,
	type WorkspaceMcpServer,
	type WorkspaceSettingsPageProps,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@kilo-desktop/ui/components/input-group";
import {
	GlobalSettingsButton,
	SettingsPageHeader,
	SettingsSection,
} from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_SURFACE } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";
import { Toggle } from "@kilo-desktop/ui/components/toggle";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { MARKETPLACE_PLUGIN_ID, MARKETPLACE_SETTINGS_SECTION } from "../contracts/index";
import type { MarketplaceItem, WorkspaceTool } from "../contracts/schemas";
import { marketplaceQueryOptions, useMarketplace, useMarketplaceMutation } from "./marketplace";
import {
	currentCatalogItem,
	InstallDialog,
	MarketplaceCatalogDialog,
	TypeIcon,
} from "./MarketplaceSettings";
import { installedScopes, selectToolsAndSkills } from "./marketplace-filter";

type ToolType = WorkspaceTool["type"];
type Origin = "app" | "overridden" | "workspace";

const SECTIONS: ReadonlyArray<{ type: ToolType; title: string }> = [
	{ type: "mcp", title: "Tools" },
	{ type: "skill", title: "Skills" },
	{ type: "command", title: "Commands" },
];

const ORIGIN_STYLE: Record<Origin, { label: string; text: string; dot: string }> = {
	app: {
		label: "Global",
		text: "text-muted-foreground",
		dot: "border-muted-foreground border-[1.5px]",
	},
	overridden: { label: "Overridden", text: "text-info", dot: "bg-info" },
	workspace: { label: "Workspace only", text: "text-warning", dot: "bg-warning" },
};

const ICON_STYLE: Record<ToolType, string> = {
	mcp: "text-sky-500!",
	skill: "text-amber-500!",
	command: "text-violet-500!",
};

function ToolIcon({ type }: { type: ToolType }) {
	return (
		<span className={cn("contents [&>svg]:size-4", ICON_STYLE[type])}>
			{type === "command" ? <CommandIcon aria-hidden /> : <TypeIcon type={type} />}
		</span>
	);
}

/**
 * Workspace settings → Tools & Skills (kilo.work-sessions' `workspace-settings-page`):
 * the MCP servers, skills and commands agents have in one workspace, from the
 * App library or the workspace's own. Only MCP servers can be turned off for
 * one workspace (`mcp.<name>.enabled` in its kilo.json), so only they toggle;
 * items installed into the workspace can be removed. "Add to workspace" is
 * the Kilo Marketplace, installing into this workspace.
 */
export function WorkspaceTools({ workspace }: WorkspaceSettingsPageProps) {
	const navigation = useDomainObject(Navigation);
	const client = useMarketplace();
	const config = useDomainObject(WorkspaceConfig);
	const [search, setSearch] = useState("");
	const deferredSearch = useDeferredValue(search);
	const [types, setTypes] = useState<ReadonlySet<ToolType>>(() => new Set());
	const [browsing, setBrowsing] = useState(false);
	const [installing, setInstalling] = useState<MarketplaceItem | null>(null);
	const [switches, setSwitches] = useState<readonly WorkspaceMcpServer[]>([]);
	const [switchError, setSwitchError] = useState<string | null>(null);
	const input = { workspaceId: workspace.id };
	const tools = useQuery({
		...marketplaceQueryOptions(client, "workspaceTools", input),
		placeholderData: keepPreviousData,
	});
	const catalog = useQuery({
		...marketplaceQueryOptions(client, "list", input),
		select: selectToolsAndSkills,
		enabled: browsing || installing !== null,
	});
	const remove = useMarketplaceMutation("remove", { invalidates: ["list", "workspaceTools"] });

	useEffect(() => {
		if (!config) return;
		let current = true;
		config.methods
			.mcpServers({ workspaceId: workspace.id })
			.then((result) => current && setSwitches(result.servers))
			.catch(() => undefined);
		return () => {
			current = false;
		};
	}, [config, workspace.id]);

	const switchFor = (id: string) => switches.find((server) => server.name === id);
	const setEnabled = async (id: string, enabled: boolean) => {
		if (!config) return;
		setSwitchError(null);
		try {
			const result = await config.methods.setMcpEnabled({
				workspaceId: workspace.id,
				name: id,
				enabled,
			});
			setSwitches(result.servers);
			void tools.refetch();
		} catch (reason) {
			setSwitchError(reason instanceof Error ? reason.message : "Could not save.");
		}
	};

	const term = deferredSearch.trim().toLocaleLowerCase();
	const all = (tools.data?.tools ?? []).filter(
		(tool) =>
			!term ||
			[tool.name, tool.description, tool.detail].some((value) =>
				value?.toLocaleLowerCase().includes(term),
			),
	);
	const visible = types.size === 0 ? all : all.filter((tool) => types.has(tool.type));
	const count = (type: ToolType) => all.filter((tool) => tool.type === type).length;

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="workspace-tools">
			<SettingsPageHeader
				title="Tools & Skills"
				description={
					<>
						Manage tools, skills and commands for this workspace.{" "}
						{navigation && (
							<GlobalSettingsButton
								label="Open Global Tools & Skills"
								data-qa-id="workspace-tools-open-settings"
								onClick={() => {
									void navigation.methods.openSettings({
										section: `${MARKETPLACE_PLUGIN_ID}/${MARKETPLACE_SETTINGS_SECTION}`,
									});
								}}
							/>
						)}
					</>
				}
				actions={
					<Button type="button" size="sm" onClick={() => setBrowsing(true)}>
						<PlusIcon data-icon="inline-start" aria-hidden />
						Add to workspace
					</Button>
				}
			/>
			<div className="flex min-w-0 flex-wrap items-center gap-2">
				<InputGroup
					size="sm"
					className="bg-foreground/[0.05] hover:bg-foreground/[0.07] focus-within:bg-foreground/[0.08] has-[[data-slot=input-group-control]:focus-visible]:ring-foreground/15 min-w-40 flex-1 border-0 shadow-none has-[[data-slot=input-group-control]:focus-visible]:ring-1"
				>
					<InputGroupInput
						type="search"
						value={search}
						onChange={(event) => setSearch(event.currentTarget.value)}
						placeholder={`Search tools in ${workspace.name}`}
						aria-label={`Search tools in ${workspace.name}`}
					/>
					<InputGroupAddon>
						<SearchIcon aria-hidden />
					</InputGroupAddon>
				</InputGroup>
				<div role="group" aria-label="Tool type" className="flex items-center gap-1">
					<Toggle size="sm" pressed={types.size === 0} onPressedChange={() => setTypes(new Set())}>
						All <span className="text-2xs tabular-nums opacity-60">{all.length}</span>
					</Toggle>
					{SECTIONS.map((section) => (
						<Toggle
							key={section.type}
							size="sm"
							pressed={types.has(section.type)}
							onPressedChange={(pressed) =>
								setTypes((current) => {
									const next = new Set(current);
									if (pressed) next.add(section.type);
									else next.delete(section.type);
									return next;
								})
							}
						>
							<ToolIcon type={section.type} />
							{section.title}
							<span className="text-2xs tabular-nums opacity-60">{count(section.type)}</span>
						</Toggle>
					))}
				</div>
			</div>

			{tools.error ? (
				<Alert variant="destructive">
					<CircleAlertIcon aria-hidden />
					<AlertTitle>Could not read this workspace's tools</AlertTitle>
					<AlertDescription>{tools.error.message}</AlertDescription>
				</Alert>
			) : null}
			{switchError ? <FieldError>{switchError}</FieldError> : null}
			{remove.error ? <FieldError>{remove.error.message}</FieldError> : null}

			{!tools.data ? null : visible.length === 0 ? (
				<p className={cn(SUMMARY_CARD_SURFACE, "text-muted-foreground px-4 py-3 text-sm")}>
					{tools.data.tools.length === 0
						? "No tools yet. Add one from the Kilo Marketplace."
						: "No tools match. Try a different search or filter."}
				</p>
			) : (
				SECTIONS.map((section) => {
					const rows = visible.filter((tool) => tool.type === section.type);
					if (rows.length === 0) return null;
					return (
						<SettingsSection key={section.type} title={section.title} aria-label={section.title}>
							<div className={SUMMARY_CARD_SURFACE}>
								{rows.map((tool) => (
									<ToolRow
										key={`${tool.type}:${tool.id}`}
										tool={tool}
										switched={tool.type === "mcp" ? switchFor(tool.id) : undefined}
										onEnabledChange={
											config && tool.type === "mcp"
												? (enabled) => void setEnabled(tool.id, enabled)
												: undefined
										}
										removing={
											remove.isPending &&
											remove.variables?.item.id === tool.id &&
											remove.variables.item.type === tool.type
										}
										onRemove={
											tool.removable && tool.type !== "command"
												? () =>
														remove.mutate({
															item: { type: tool.type as "mcp" | "skill", id: tool.id },
															scope: "workspace",
															workspaceId: workspace.id,
														})
												: undefined
										}
									/>
								))}
							</div>
						</SettingsSection>
					);
				})
			)}

			<MarketplaceCatalogDialog
				open={browsing}
				onOpenChange={setBrowsing}
				snapshot={catalog.data}
				isPending={catalog.isPending}
				error={catalog.error}
				workspaceId={workspace.id}
				onInstall={(item) => {
					setBrowsing(false);
					setInstalling(item);
				}}
			/>
			{installing && catalog.data ? (
				<InstallDialog
					key={`${installing.type}:${installing.id}`}
					item={currentCatalogItem(installing, catalog.data.items)}
					installed={installedScopes(installing, catalog.data.installed)}
					targets={catalog.data.targets}
					defaultWorkspaceId={workspace.id}
					workspaceOnly
					onInstalled={() => void tools.refetch()}
					onClose={() => setInstalling(null)}
				/>
			) : null}
		</div>
	);
}

function ToolRow({
	tool,
	switched,
	onEnabledChange,
	removing,
	onRemove,
}: {
	tool: WorkspaceTool;
	switched: WorkspaceMcpServer | undefined;
	onEnabledChange: ((enabled: boolean) => void) | undefined;
	removing: boolean;
	onRemove: (() => void) | undefined;
}) {
	const enabled = switched ? switched.enabled : tool.status?.status !== "disabled";
	const origin: Origin =
		tool.origin === "workspace" ? "workspace" : switched ? "overridden" : "app";
	const style = ORIGIN_STYLE[origin];
	const description =
		origin === "overridden"
			? `${enabled ? "On" : "Off"} in this workspace only`
			: tool.description || (tool.type === "command" ? "Command" : "");
	return (
		<div
			role="group"
			aria-label={tool.name}
			data-qa-id={`workspace-tool-${tool.type}-${tool.id}`}
			className="flex items-center gap-3 px-4 py-3"
		>
			<span className="bg-foreground/[0.06] flex size-8 shrink-0 items-center justify-center rounded-md">
				<ToolIcon type={tool.type} />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="truncate text-sm font-medium">{tool.name}</span>
				{tool.detail ? (
					<span className="text-muted-foreground truncate font-mono text-xs" title={tool.detail}>
						{tool.detail}
					</span>
				) : description ? (
					<span className="text-muted-foreground truncate text-xs">{description}</span>
				) : null}
			</div>
			<span className={cn("flex shrink-0 items-center gap-1.5 text-xs", style.text)}>
				<span className={cn("size-1.5 rounded-full", style.dot)} aria-hidden />
				{style.label}
			</span>
			{onRemove ? (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					disabled={removing}
					aria-label={`Remove ${tool.name} from this workspace`}
					onClick={onRemove}
				>
					<Trash2Icon />
				</Button>
			) : null}
			{onEnabledChange ? (
				<Switch
					aria-label={`${tool.name} in this workspace`}
					checked={enabled}
					onCheckedChange={onEnabledChange}
				/>
			) : (
				<span className="w-8 shrink-0" aria-hidden />
			)}
		</div>
	);
}
