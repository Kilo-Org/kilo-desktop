import { useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { PuzzleIcon } from "lucide-react";

import {
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarSearch,
} from "@kilo-desktop/ui/components/sidebar";

import { cn } from "@kilo-desktop/ui/lib/utils";

import type { SettingsSectionImplementation } from "../../contracts";
import { useSettingsGroups, useSettingsSections } from "./sections";

/**
 * The Settings modal's rail: section search and the sections plugins
 * contribute, grouped by category. Below `md` it is an icon rail that
 * expands over the content while searching.
 */
export function SettingsSidebar() {
	const sections = useSettingsSections();
	const pathname = useRouterState({ select: (state) => state.location.pathname });
	const [query, setQuery] = useState("");
	const [searchFocused, setSearchFocused] = useState(false);
	const expanded = searchFocused || query !== "";
	// Labels are hidden in the compact rail unless it's expanded for a search.
	const compactHidden = expanded ? undefined : "max-md:sr-only";
	const needle = query.trim().toLowerCase();
	const filtered =
		needle === ""
			? sections
			: sections.filter((section) => section.metadata.title.toLowerCase().includes(needle));
	const groups = useSettingsGroups(filtered);

	return (
		<nav
			aria-label="Settings"
			className={cn(
				"bg-muted/40 flex w-60 shrink-0 flex-col border-r px-2 pt-3 pb-2 max-md:w-14",
				expanded &&
					"max-md:bg-background max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-10 max-md:w-full",
			)}
			data-qa-id="settings-sidebar"
		>
			{sections.length > 0 ? (
				<div className="mb-3 [&_[data-sidebar=search]]:gap-2">
					<SidebarSearch
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
						onFocus={() => setSearchFocused(true)}
						onBlur={() => setSearchFocused(false)}
						className={cn(!expanded && "max-md:placeholder:text-transparent")}
						aria-label="Search settings"
						placeholder="Search settings"
						data-qa-id="settings-search"
					/>
				</div>
			) : null}
			{filtered.length > 0 ? (
				<div
					className="scroll-fade-y -mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1 pb-0.5"
					data-qa-id="settings-section-nav"
					aria-label="Settings sections"
				>
					{groups.map((category) => (
						<div key={category.key} className="flex flex-col gap-px">
							<SidebarGroupLabel
								className={cn(
									"text-sidebar-foreground/60 h-7 px-2 text-sm font-medium",
									compactHidden,
								)}
								data-qa-id={`settings-group-${category.id}`}
							>
								{category.title}
							</SidebarGroupLabel>
							<SidebarMenu className="gap-px">
								{category.sections.map((section) => {
									const Icon =
										(section.implementation as SettingsSectionImplementation | undefined)?.icon ??
										PuzzleIcon;
									return (
										<SidebarMenuItem key={section.key}>
											<SidebarMenuButton
												isActive={pathname === `/settings/${section.id}`}
												render={<Link to={`/settings/${section.id}`} />}
												className="gap-2 rounded-lg"
												data-qa-id={`settings-section-${section.id}`}
											>
												<Icon />
												<span className={compactHidden}>{section.metadata.title}</span>
											</SidebarMenuButton>
										</SidebarMenuItem>
									);
								})}
							</SidebarMenu>
						</div>
					))}
				</div>
			) : null}
		</nav>
	);
}
