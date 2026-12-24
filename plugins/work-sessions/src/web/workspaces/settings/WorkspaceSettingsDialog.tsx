import {
	BookOpenIcon,
	BotIcon,
	ChevronsUpDownIcon,
	CpuIcon,
	FolderIcon,
	LayoutDashboardIcon,
	PlugIcon,
	ShieldCheckIcon,
	type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Dialog, DialogContent, DialogTitle } from "@kilo-desktop/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";
import {
	SidebarGroupLabel,
	SidebarMenuButton,
	SidebarSearch,
} from "@kilo-desktop/ui/components/sidebar";
import {
	SettingsPageFrame,
	SettingsPageHeader,
	SETTINGS_DIALOG_CLASS,
	SETTINGS_SEARCH_CLASS,
	settingsSearchText,
	matchesSettingsLabel,
} from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_EMPTY } from "@kilo-desktop/ui/components/summary-card";

import type { Contribution } from "@kilo-desktop/kernel";
import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";

import {
	WorkspaceSettingsPage,
	type Workspace,
	type WorkspaceSettingsPageImplementation,
} from "../../../contracts";
import { workspaceGlyphStyle } from "../workspace-glyph-style";
import { WorkspaceMemoryInstructions } from "./WorkspaceMemoryInstructions";
import { WorkspaceModels } from "./WorkspaceModels";
import { WorkspaceOverview } from "./WorkspaceOverview";
import { WorkspacePermissions } from "./WorkspacePermissions";

type BuiltInPageId = "overview" | "memory" | "models" | "agents" | "permissions" | "tools";
/** A built-in page's id, or a contributed page's contribution key. */
type PageId = string;
type GroupId = "workspace" | "ai";

type Page = {
	id: PageId;
	title: string;
	icon: LucideIcon | WorkspaceSettingsPageImplementation["icon"];
	/** What the page will hold, shown while it is not built yet. */
	upcoming?: string;
	/** A contributed page (another plugin's `workspace-settings-page`). */
	contributed?: WorkspaceSettingsPageImplementation;
	/** Its contribution, to render it as its own plugin. */
	contribution?: Contribution<typeof WorkspaceSettingsPage>;
	/** The built-in placeholder a contributed page replaces. */
	fills?: BuiltInPageId;
};

type PageGroup = { id: GroupId; title: string; pages: readonly Page[] };

const BUILT_IN_GROUPS: readonly (Omit<PageGroup, "pages"> & {
	pages: readonly (Page & { id: BuiltInPageId })[];
})[] = [
	{
		id: "workspace",
		title: "Workspace",
		pages: [{ id: "overview", title: "Overview", icon: LayoutDashboardIcon }],
	},
	{
		id: "ai",
		title: "AI",
		pages: [
			{
				id: "agents",
				title: "Agents",
				icon: BotIcon,
				upcoming: "The default agent and per-agent models.",
			},
			{ id: "memory", title: "Memory & Instructions", icon: BookOpenIcon },
			{
				id: "models",
				title: "Models",
				icon: CpuIcon,
			},
			{
				id: "permissions",
				title: "Permissions",
				icon: ShieldCheckIcon,
			},
			{
				id: "tools",
				title: "Tools & Skills",
				icon: PlugIcon,
				upcoming: "Manage tools and skills for this workspace.",
			},
		],
	},
];

/**
 * The nav's pages: the built-ins, with each contributed page in place of the
 * placeholder it fills, or after its group's built-ins.
 */
function usePageGroups(): readonly PageGroup[] {
	const contributions = useExtensions(WorkspaceSettingsPage).filter(
		(contribution) => contribution.implementation,
	);
	return BUILT_IN_GROUPS.map((group) => {
		const pageFor = (contribution: (typeof contributions)[number]): Page => ({
			id: contribution.key,
			title: contribution.metadata.title,
			icon: contribution.implementation!.icon,
			contributed: contribution.implementation!,
			contribution,
			...(contribution.metadata.fills ? { fills: contribution.metadata.fills } : {}),
		});
		const filled = new Map(
			contributions
				.filter((contribution) => contribution.metadata.fills)
				.map((contribution) => [contribution.metadata.fills, contribution]),
		);
		const pages: Page[] = group.pages.map((page) => {
			const filling = page.id === "agents" || page.id === "tools" ? filled.get(page.id) : undefined;
			return filling ? pageFor(filling) : page;
		});
		for (const contribution of contributions) {
			if (contribution.metadata.group === group.id && !contribution.metadata.fills) {
				pages.push(pageFor(contribution));
			}
		}
		return { ...group, pages };
	});
}

/** Direct links and Overview use built-in ids even when a plugin fills the page. */
export function WorkspaceSettingsDialog({
	workspace,
	initialPage = "overview",
	workspaces,
	unavailableFolderIds,
	onClose,
	onWorkspaceChange,
}: {
	workspace: Workspace;
	/** The page to open on: a built-in page id, e.g. `models`. */
	initialPage?: string;
	workspaces: readonly Workspace[];
	unavailableFolderIds: readonly string[];
	onClose(): void;
	onWorkspaceChange(workspace: Workspace): void;
}) {
	const groups = usePageGroups();
	const pages = groups.flatMap((group) => group.pages);
	const [pageId, setPageId] = useState<PageId>(initialPage);
	const page =
		pages.find((candidate) => candidate.id === pageId || candidate.fills === pageId) ?? pages[0]!;
	const pageTitles = Object.fromEntries(
		BUILT_IN_GROUPS.flatMap((group) => group.pages).map((builtIn) => [builtIn.id, builtIn.title]),
	) as Record<BuiltInPageId, string>;

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				data-qa-id="workspace-settings-dialog"
				showCloseButton={false}
				className={SETTINGS_DIALOG_CLASS}
			>
				<DialogTitle className="sr-only">{`${workspace.name} settings`}</DialogTitle>
				<nav aria-label="Workspace settings" className="flex w-52 shrink-0 flex-col gap-3 p-3">
					<SettingsNav
						groups={groups}
						pageId={page.id}
						onPageChange={setPageId}
						switcher={
							<WorkspaceSwitcher
								workspace={workspace}
								workspaces={workspaces}
								onWorkspaceChange={onWorkspaceChange}
							/>
						}
					/>
				</nav>
				<SettingsPageFrame key={`${workspace.id}:${page.id}`}>
					<div className="min-w-0">
						{page.id === "overview" ? (
							<WorkspaceOverview
								workspace={workspace}
								unavailableFolderIds={unavailableFolderIds}
								pageTitles={pageTitles}
								onOpenPage={setPageId}
							/>
						) : page.id === "memory" ? (
							<WorkspaceMemoryInstructions workspace={workspace} />
						) : page.id === "models" ? (
							<WorkspaceModels workspace={workspace} />
						) : page.id === "permissions" ? (
							<WorkspacePermissions workspace={workspace} />
						) : page.contributed ? (
							<RenderContribution
								contribution={page.contribution!}
								props={{ workspace }}
								select={(implementation: WorkspaceSettingsPageImplementation) =>
									implementation.component
								}
							/>
						) : (
							<UpcomingPage page={page} />
						)}
					</div>
				</SettingsPageFrame>
			</DialogContent>
		</Dialog>
	);
}

function SettingsNav({
	groups,
	pageId,
	onPageChange,
	switcher,
}: {
	groups: readonly PageGroup[];
	pageId: PageId;
	onPageChange(pageId: PageId): void;
	switcher: ReactNode;
}) {
	const [query, setQuery] = useState("");
	const needle = settingsSearchText(query);
	const filtered = groups
		.map((group) => ({
			...group,
			pages: group.pages.filter(
				(page) =>
					matchesSettingsLabel(page.title, needle) ||
					page.contribution?.metadata.keywords?.some((keyword) =>
						matchesSettingsLabel(keyword, needle),
					),
			),
		}))
		.filter((group) => group.pages.length > 0);
	const selectPage = (id: PageId) => {
		setQuery("");
		onPageChange(id);
	};

	return (
		<>
			<div className={SETTINGS_SEARCH_CLASS}>
				<SidebarSearch
					value={query}
					onChange={(event) => setQuery(event.currentTarget.value)}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Escape" && query) {
							event.preventDefault();
							event.stopPropagation();
							setQuery("");
						}
						const first = filtered[0]?.pages[0];
						if (event.key === "Enter" && needle && first) selectPage(first.id);
					}}
					aria-label="Search workspace settings"
					placeholder="Search"
					data-qa-id="workspace-settings-search"
				/>
			</div>
			{switcher}
			<div className="scroll-fade-y -mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 pb-0.5">
				{filtered.length === 0 ? (
					<p role="status" className="text-muted-foreground px-2 py-1 text-sm">
						No matching pages
					</p>
				) : null}
				{filtered.map((group) => (
					<div key={group.title} className="flex flex-col gap-px">
						<SidebarGroupLabel className="text-sidebar-foreground/60 h-6 px-2 text-xs font-medium">
							{group.title}
						</SidebarGroupLabel>
						{group.pages.map(({ id, title, icon: Icon }) => (
							<SidebarMenuButton
								key={id}
								isActive={id === pageId}
								type="button"
								aria-current={id === pageId ? "page" : undefined}
								data-qa-id={`workspace-settings-page-${id.replace(/[^a-z0-9-]+/gi, "-")}`}
								onClick={() => selectPage(id)}
								className="gap-2 rounded-lg"
							>
								<Icon aria-hidden />
								<span className="truncate">{title}</span>
							</SidebarMenuButton>
						))}
					</div>
				))}
			</div>
		</>
	);
}

function WorkspaceSwitcher({
	workspace,
	workspaces,
	onWorkspaceChange,
}: {
	workspace: Workspace;
	workspaces: readonly Workspace[];
	onWorkspaceChange(workspace: Workspace): void;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				data-qa-id="workspace-settings-picker"
				aria-label={`Workspace: ${workspace.name}`}
				className="bg-foreground/[0.05] hover:bg-foreground/[0.07] flex h-8 shrink-0 items-center gap-2 rounded-lg pr-2 pl-2.5 text-sm font-medium transition-colors"
			>
				<FolderIcon
					className="size-3.5 shrink-0"
					style={workspaceGlyphStyle(workspace.color)}
					aria-hidden
				/>
				<span className="min-w-0 flex-1 truncate text-left">{workspace.name}</span>
				<ChevronsUpDownIcon className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-(--anchor-width)">
				<DropdownMenuGroup>
					<DropdownMenuLabel>Workspaces</DropdownMenuLabel>
					<DropdownMenuRadioGroup
						value={workspace.id}
						onValueChange={(id) => {
							const next = workspaces.find((candidate) => candidate.id === id);
							if (next) onWorkspaceChange(next);
						}}
					>
						{workspaces.map((candidate) => (
							<DropdownMenuRadioItem closeOnClick key={candidate.id} value={candidate.id}>
								<FolderIcon style={workspaceGlyphStyle(candidate.color)} aria-hidden />
								<span className="truncate">{candidate.name}</span>
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function UpcomingPage({ page }: { page: Page }) {
	const Icon = page.icon;
	return (
		<div className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader title={page.title} description={null} />
			<Empty className={SUMMARY_CARD_EMPTY}>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<Icon aria-hidden />
					</EmptyMedia>
					<EmptyTitle>Coming soon</EmptyTitle>
					<EmptyDescription>
						{page.upcoming} Until then, this workspace uses Global AI settings.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		</div>
	);
}
