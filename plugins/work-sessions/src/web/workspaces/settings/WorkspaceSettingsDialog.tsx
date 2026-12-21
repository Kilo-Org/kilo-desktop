import {
	BookOpenIcon,
	BotIcon,
	ChevronsUpDownIcon,
	CpuIcon,
	FolderIcon,
	LayoutDashboardIcon,
	PlugIcon,
	SearchIcon,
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
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@kilo-desktop/ui/components/input-group";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { SUMMARY_CARD_EMPTY } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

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
import { LeaveForGlobalDefaults } from "./settings-scope";
import { WorkspaceOverview } from "./WorkspaceOverview";
import { WorkspacePermissions } from "./WorkspacePermissions";

type BuiltInPageId = "overview" | "memory" | "models" | "agents" | "permissions" | "tools";
/** A built-in page's id, or a contributed page's contribution key. */
type PageId = string;
type GroupId = "workspace" | "behavior" | "tools-and-context";

type Page = {
	id: PageId;
	title: string;
	icon: LucideIcon | WorkspaceSettingsPageImplementation["icon"];
	/** What the page will hold, shown while it is not built yet. */
	upcoming?: string;
	/** A contributed page (another plugin's `workspace-settings-page`). */
	contributed?: WorkspaceSettingsPageImplementation;
	/** Its contribution, to render it as its own plugin. */
	contribution?: Contribution;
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
		pages: [
			{ id: "overview", title: "Overview", icon: LayoutDashboardIcon },
			{
				id: "memory",
				title: "Memory & Instructions",
				icon: BookOpenIcon,
			},
		],
	},
	{
		id: "behavior",
		title: "Behavior",
		pages: [
			{
				id: "agents",
				title: "Agents",
				icon: BotIcon,
				upcoming: "The default agent and per-agent models.",
			},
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
		],
	},
	{
		id: "tools-and-context",
		title: "Tools and context",
		pages: [
			{
				id: "tools",
				title: "Tools",
				icon: PlugIcon,
				upcoming: "The MCPs, skills, commands and plugins that are turned on.",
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
			const filling = filled.get(page.id as "tools");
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

/** The page a built-in id names now: itself, or the contributed page filling it. */
function resolvePageId(groups: readonly PageGroup[], id: BuiltInPageId): PageId {
	const pages = groups.flatMap((group) => group.pages);
	return pages.find((page) => page.fills === id)?.id ?? id;
}

/**
 * Workspace settings, opened from a workspace's menu: a page nav (search and
 * a workspace switcher) beside the open page. Only Overview is built; the
 * rest are placeholders until per-workspace settings can be stored.
 */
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
	const page = pages.find((candidate) => candidate.id === pageId) ?? pages[0]!;
	const pageTitles = Object.fromEntries(
		BUILT_IN_GROUPS.flatMap((group) => group.pages).map((builtIn) => [builtIn.id, builtIn.title]),
	) as Record<BuiltInPageId, string>;

	return (
		<LeaveForGlobalDefaults onLeave={onClose}>
			<Dialog open onOpenChange={(open) => !open && onClose()}>
				<DialogContent
					data-qa-id="workspace-settings-dialog"
					className="flex h-[min(50rem,calc(100dvh-4rem))] w-[min(64rem,calc(100vw-4rem))] max-w-none gap-0 overflow-hidden p-0 sm:max-w-none"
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
					<div className="scroll-fade-y min-w-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto pt-12 pr-4 pb-7 pl-4">
						<div className="mx-auto w-full max-w-3xl">
							{page.id === "overview" ? (
								<WorkspaceOverview
									workspace={workspace}
									unavailableFolderIds={unavailableFolderIds}
									pageTitles={pageTitles}
									onOpenPage={(id) => setPageId(resolvePageId(groups, id))}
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
									props={{ workspace, onLeave: onClose }}
									select={(implementation: WorkspaceSettingsPageImplementation) =>
										implementation.component
									}
								/>
							) : (
								<UpcomingPage page={page} />
							)}
						</div>
					</div>
				</DialogContent>
			</Dialog>
		</LeaveForGlobalDefaults>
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
	const needle = query.trim().toLowerCase();
	const filtered = groups
		.map((group) => ({
			...group,
			pages: group.pages.filter((page) => page.title.toLowerCase().includes(needle)),
		}))
		.filter((group) => group.pages.length > 0);

	return (
		<>
			<InputGroup className="bg-foreground/[0.05] hover:bg-foreground/[0.07] focus-within:bg-foreground/[0.08] has-[[data-slot=input-group-control]:focus-visible]:ring-foreground/15 h-8 shrink-0 rounded-lg border-0 shadow-none has-[[data-slot=input-group-control]:focus-visible]:ring-1">
				<InputGroupAddon>
					<SearchIcon aria-hidden />
				</InputGroupAddon>
				<InputGroupInput
					type="search"
					value={query}
					onChange={(event) => setQuery(event.currentTarget.value)}
					aria-label="Search workspace settings"
					placeholder="Search"
					data-qa-id="workspace-settings-search"
				/>
			</InputGroup>
			{switcher}
			<div className="scroll-fade-y -mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
				{filtered.map((group) => (
					<div key={group.title} className="flex flex-col gap-px">
						<div className="text-sidebar-foreground/60 flex h-6 items-center px-2 text-xs font-medium">
							{group.title}
						</div>
						{group.pages.map(({ id, title, icon: Icon }) => (
							<button
								key={id}
								type="button"
								aria-current={id === pageId ? "page" : undefined}
								data-qa-id={`workspace-settings-page-${id.replace(/[^a-z0-9-]+/gi, "-")}`}
								onClick={() => onPageChange(id)}
								className={cn(
									"hover:bg-state-hover flex h-8 items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors [&_svg]:size-3.5 [&_svg]:shrink-0",
									id === pageId && "bg-state-selected hover:bg-state-selected",
								)}
							>
								<Icon aria-hidden />
								<span className="truncate">{title}</span>
							</button>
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
						{page.upcoming} Until then, this workspace follows Global Defaults.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		</div>
	);
}
