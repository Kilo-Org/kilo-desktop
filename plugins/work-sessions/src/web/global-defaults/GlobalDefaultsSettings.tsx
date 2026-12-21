import {
	BookOpenIcon,
	BotIcon,
	ChevronRightIcon,
	CpuIcon,
	PlugIcon,
	ShieldCheckIcon,
	type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import {
	SettingsPageHeader,
	SettingsSection,
	useSettingsBreadcrumbs,
	useSettingsTarget,
	useSettingsTargetKey,
	NestedSettingsTrail,
} from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";

import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";

import { AgentLibrary, type GlobalDefaultSetting } from "../../contracts";
import {
	globalDefaultsSetting,
	type GlobalDefaultsPage,
} from "../workspaces/settings/settings-scope";
import {
	GlobalElsewhere,
	GlobalInstructions,
	GlobalModels,
	GlobalPermissions,
} from "./GlobalDefaultsPages";
import { OverridesBadge } from "./OverridesBadge";
import { useGlobalOverrides } from "./useGlobalDefaults";

type PageInfo = {
	id: GlobalDefaultsPage;
	title: string;
	description: string;
	icon: LucideIcon;
	/** The overrides counted on the page's row. */
	settings: readonly GlobalDefaultSetting[];
	verb?: string;
};

/** The same pages and groups as the workspace settings rail (less Overview, which is per workspace). */
const GROUPS: readonly { title: string; pages: readonly PageInfo[] }[] = [
	{
		title: "Workspace",
		pages: [
			{
				id: "memory",
				title: "Memory & Instructions",
				description: "Memory model, instruction files and commit message prompt",
				icon: BookOpenIcon,
				settings: ["instructions", "memoryModel", "commitPrompt"],
				verb: "Extended",
			},
		],
	},
	{
		title: "Behavior",
		pages: [
			{
				id: "agents",
				title: "Agents",
				description: "Mine, my organization's and Kilo's built-ins: every workspace has them",
				icon: BotIcon,
				settings: [],
			},
			{
				id: "models",
				title: "Models",
				description: "Default and small model",
				icon: CpuIcon,
				settings: ["model", "smallModel", "effort"],
			},
			{
				id: "permissions",
				title: "Permissions",
				description: "Auto-approve rules checked after a workspace's own",
				icon: ShieldCheckIcon,
				settings: ["permissions"],
				verb: "Extended",
			},
		],
	},
	{
		title: "Tools and context",
		pages: [
			{
				id: "tools",
				title: "Tools",
				description: "MCPs and skills in the App library",
				icon: PlugIcon,
				settings: ["mcp"],
			},
		],
	},
];
const PAGES = GROUPS.flatMap((group) => group.pages);
// Only the key: an address can carry more after it (`…-models?sessionId=…`).
const pageFromTarget = (target: string | null) => {
	const key = target?.split("?")[0];
	return PAGES.find((page) => globalDefaultsSetting(page.id) === key)?.id ?? null;
};

/**
 * Settings → Global Defaults: what every workspace starts with, in the user's
 * global Kilo config (shared with the Kilo CLI and VS Code). The same pages
 * as workspace settings; each row says which workspaces override it, and
 * those open on the workspace's own page. `openSettings` to a page's
 * `kilo.shell/setting` opens that page (workspace settings' arrows do).
 */
export function GlobalDefaultsSettings() {
	const asked = pageFromTarget(useSettingsTargetKey());
	const [chosen, setChosen] = useState<GlobalDefaultsPage | null>(asked);
	// A jump to one of the pages (search, or a workspace's arrow) wins while it lasts.
	const [lastAsked, setLastAsked] = useState(asked);
	if (lastAsked !== asked) {
		setLastAsked(asked);
		if (asked) setChosen(asked);
	}
	const page = asked ?? chosen;
	const setPage = setChosen;
	const open = PAGES.find((entry) => entry.id === page);
	return open ? (
		<GlobalDefaultsPageView page={open} onBack={() => setPage(null)} />
	) : (
		<GlobalDefaultsLanding onOpen={setPage} />
	);
}

function GlobalDefaultsLanding({ onOpen }: { onOpen(page: GlobalDefaultsPage): void }) {
	const overrides = useGlobalOverrides();
	useSettingsBreadcrumbs([]);
	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="global-defaults">
			<SettingsPageHeader description="The values every workspace starts with. A workspace inherits them until it sets its own." />
			{GROUPS.map((group) => (
				<SettingsSection key={group.title} title={group.title}>
					<SummaryCard.Group>
						{group.pages.map((entry) => {
							const Icon = entry.icon;
							return (
								<SummaryCard.Row key={entry.id} className="hover:bg-state-hover transition-colors">
									<SummaryCard.Button
										aria-label={`Open ${entry.title}`}
										data-qa-id={`global-defaults-page-${entry.id}`}
										onClick={() => onOpen(entry.id)}
									>
										<SummaryCard.Icon>
											<Icon aria-hidden />
										</SummaryCard.Icon>
										<SummaryCard.Content>
											<SummaryCard.Title>{entry.title}</SummaryCard.Title>
											<SummaryCard.Description>{entry.description}</SummaryCard.Description>
										</SummaryCard.Content>
									</SummaryCard.Button>
									<SummaryCard.Actions className="gap-2">
										{entry.settings.length > 0 ? (
											<OverridesBadge
												overrides={overrides.of(...entry.settings)}
												{...(entry.verb ? { verb: entry.verb } : {})}
												pageTitle={entry.title}
												onOpen={
													overrides.openWorkspace
														? (workspaceId) => void overrides.openWorkspace?.(workspaceId, entry.id)
														: undefined
												}
											/>
										) : null}
										<ChevronRightIcon
											aria-hidden
											className="text-muted-foreground pointer-events-none! size-4"
										/>
									</SummaryCard.Actions>
								</SummaryCard.Row>
							);
						})}
					</SummaryCard.Group>
				</SettingsSection>
			))}
		</div>
	);
}

function GlobalDefaultsPageView({ page, onBack }: { page: PageInfo; onBack(): void }) {
	return page.id === "agents" ? (
		<GlobalAgents page={page} onBack={onBack} />
	) : (
		<GlobalSettingsPage page={page} onBack={onBack} />
	);
}

/** Global Defaults › Agents: the agent library itself, drilling into agents below "Agents". */
function GlobalAgents({ page, onBack }: { page: PageInfo; onBack(): void }) {
	const library = useExtensions(AgentLibrary).find((entry) => entry.implementation);
	const target = useSettingsTarget(globalDefaultsSetting(page.id));
	return (
		<div {...target} className="min-w-0">
			<NestedSettingsTrail label={page.title} onSectionSelect={onBack}>
				{library ? (
					<RenderContribution
						contribution={library}
						props={{ title: page.title, showDefaultAgent: true }}
					/>
				) : (
					<GlobalElsewhere
						title="Agents"
						description="Agents in your Kilo settings folder and Kilo's built-ins are in every workspace. A workspace can turn one off."
						section="kilo.chat/agents"
						linkLabel="Open Agents"
					/>
				)}
			</NestedSettingsTrail>
		</div>
	);
}

function GlobalSettingsPage({ page, onBack }: { page: PageInfo; onBack(): void }) {
	// "Global Defaults › Models", where Global Defaults leads back to the pages.
	useSettingsBreadcrumbs([{ label: page.title }], { onSectionSelect: onBack });
	const target = useSettingsTarget(globalDefaultsSetting(page.id));
	return (
		<div {...target} className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader title={page.title} description={page.description} />
			{page.id === "models" ? <GlobalModels /> : null}
			{page.id === "memory" ? <GlobalInstructions /> : null}
			{page.id === "permissions" ? <GlobalPermissions /> : null}
			{page.id === "tools" ? (
				<GlobalElsewhere
					title="Tools"
					description="MCPs and skills installed for all workspaces live in the App library. A workspace can turn an MCP off or add its own."
					section="kilo.marketplace/kilo-marketplace"
					linkLabel="Open Agent Behavior"
				/>
			) : null}
		</div>
	);
}
