import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
	Navigate,
	Outlet,
	useNavigate,
	useParams,
	useRouterState,
	useSearch,
} from "@tanstack/react-router";
import { XIcon } from "lucide-react";

import { RenderContribution } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { cn } from "@kilo-desktop/ui/lib/utils";
import { Dialog, DialogClose, DialogContent } from "@kilo-desktop/ui/components/dialog";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";
import {
	SettingsPageHeader,
	SettingsSectionProvider,
	SettingsTargetProvider,
	SettingsTrailProvider,
	SettingsHeaderSlotsProvider,
	createSettingsTrailStore,
	type SettingsTargetState,
} from "@kilo-desktop/ui/components/settings-page-header";

import type { SettingsSectionImplementation } from "../../contracts";
import {
	readLastSettingsSection,
	resolveLandingSection,
	useSettingsGroups,
	useSettingsSections,
	writeLastSettingsSection,
} from "./sections";
import { useSearchableSettings } from "./search";
import { SettingsBreadcrumbs } from "./SettingsBreadcrumbs";
import { SettingsSidebar } from "./SettingsSidebar";

// Pages fill the width the modal leaves them. Capping or centering them here would
// shift their content out of line with the modal header's title and actions.
const COLUMN = "w-full min-w-0";

const selectComponent = (implementation: SettingsSectionImplementation) => implementation.component;

/**
 * Settings, a modal over the home view at `/settings/<section>`: the section
 * rail on the left and the section on the right. It is the shared
 * DialogContent, so it looks and dismisses like every other modal; closing
 * animates out, then returns to "/".
 */
export function SettingsLayout() {
	const navigate = useNavigate();
	const pathname = useRouterState({ select: (state) => state.location.pathname });
	const { setting } = useSearch({ strict: false }) as { setting?: string };
	const popup = useRef<HTMLDivElement>(null);
	const scroller = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(true);
	const [trail] = useState(createSettingsTrailStore);
	const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
	const [descriptionSlot, setDescriptionSlot] = useState<HTMLElement | null>(null);
	const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);

	const previousPathname = useRef(pathname);
	useLayoutEffect(() => {
		if (previousPathname.current === pathname) return;
		previousPathname.current = pathname;
		if (!scroller.current) return;
		scroller.current.scrollTo({ top: 0, behavior: "instant" });
		if (setting) return;
		// An in-flight compositor smooth scroll from the previous section can commit
		// one more frame delta after the synchronous reset; clamp again on the next frame.
		const frame = requestAnimationFrame(() => {
			scroller.current?.scrollTo({ top: 0, behavior: "instant" });
		});
		return () => cancelAnimationFrame(frame);
	}, [pathname, setting]);

	return (
		<Dialog
			open={open}
			// Focus trap without Base UI's scroll lock: the shell never scrolls the document, and the
			// lock rewrites <html>/<body> overflow, relaying out the whole app on open and close.
			modal="trap-focus"
			disablePointerDismissal
			onOpenChange={(next, details) => {
				if (next) return;
				// Esc in a search with text clears the search instead.
				const target = details.event?.target;
				if (
					details.reason === "escape-key" &&
					target instanceof HTMLInputElement &&
					target.matches("[data-settings-search]") &&
					target.value !== ""
				) {
					return details.cancel();
				}
				// Closing unmounts a focused field without a blur; blur first so commit-on-blur fields save.
				const focused = document.activeElement;
				if (focused instanceof HTMLElement && popup.current?.contains(focused)) focused.blur();
				setOpen(false);
			}}
			onOpenChangeComplete={(next) => {
				if (!next) void navigate({ to: "/" });
			}}
		>
			<DialogContent
				ref={popup}
				initialFocus={() => {
					if (!setting && window.matchMedia?.("(min-width: 768px)").matches) {
						const search = popup.current?.querySelector<HTMLInputElement>("[data-settings-search]");
						if (search) return search;
					}
					return popup.current;
				}}
				aria-label="Settings"
				showCloseButton={false}
				data-qa-id="settings-modal"
				overlayClassName="data-open:animate-none!"
				className="top-[calc(50%+var(--shell-titlebar-height,2.5rem)/2)] flex h-[min(50rem,calc(100dvh-var(--shell-titlebar-height,2.5rem)-4rem))] w-[min(64rem,calc(100vw-4rem))] max-w-none gap-0 overflow-hidden p-0 [--settings-surface:var(--dialog-surface)] data-open:animate-none! sm:max-w-none"
			>
				<SettingsSidebar />
				<div className="flex min-h-0 min-w-0 flex-1 flex-col" data-qa-id="settings-page">
					<header className="flex shrink-0 items-center justify-between gap-4 pt-3 pr-7 pb-1.5 pl-4">
						<div className="flex min-h-8 min-w-0 flex-1 items-center pl-4">
							<SettingsBreadcrumbs trail={trail} titleSlot={setTitleSlot} />
						</div>
						<div className="flex shrink-0 items-center gap-2">
							<div
								ref={setActionsSlot}
								className="peer flex shrink-0 items-center gap-2 empty:hidden"
							/>
							<span
								aria-hidden="true"
								className="bg-border-subtle h-4 w-px shrink-0 peer-empty:hidden"
							/>
							<DialogClose
								aria-label="Close settings"
								data-qa-id="settings-close"
								className="text-muted-foreground hover:text-foreground -mr-1.5"
								render={<Button variant="ghost" size="icon-sm" />}
							>
								<XIcon />
							</DialogClose>
						</div>
					</header>
					<div
						ref={scroller}
						className="scroll-fade-y mb-2 flex min-h-0 flex-1 [scrollbar-gutter:stable] flex-col overflow-x-hidden overflow-y-auto pt-1.5 pr-4 pb-7 pl-4"
					>
						<div className={cn(COLUMN, "flex flex-1 flex-col has-[[data-settings-fill]]:min-h-0")}>
							<div
								ref={setDescriptionSlot}
								className="text-muted-foreground mb-4 min-w-0 pl-4 text-sm leading-normal text-pretty empty:hidden"
							/>
							<SettingsTrailProvider value={trail}>
								<SettingsHeaderSlotsProvider
									value={{ title: titleSlot, description: descriptionSlot, actions: actionsSlot }}
								>
									<Outlet />
								</SettingsHeaderSlotsProvider>
							</SettingsTrailProvider>
						</div>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}

/** `/settings`: lands on the last visited section, or the first. */
export function SettingsLanding() {
	const sections = useSettingsSections();
	const inSidebarOrder = useSettingsGroups(sections).flatMap((group) => group.sections);
	const { setting } = useSearch({ strict: false }) as { setting?: string };
	// Opened to a setting without its section: go to the section it's on.
	const owner = useSearchableSettings(sections).find((entry) => entry.setting.key === setting);
	if (owner) {
		return <Navigate to={`/settings/${owner.section.id}`} search={{ setting }} replace />;
	}
	const landing = resolveLandingSection(inSidebarOrder, readLastSettingsSection());
	if (landing) return <Navigate to={`/settings/${landing.id}`} replace />;
	return (
		<Empty data-qa-id="settings-empty">
			<EmptyHeader>
				<EmptyTitle>No settings yet</EmptyTitle>
				<EmptyDescription>Plugins that have settings will list them here.</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}

function SectionFrame({ children }: { readonly children: ReactNode }) {
	// Sections that manage their own scrolling mark their root `data-settings-fill`.
	return (
		<div className="flex w-full min-w-0 flex-1 flex-col has-[[data-settings-fill]]:min-h-0">
			{children}
		</div>
	);
}

// How long a jump waits for its row, for rows that appear once their data loads.
const TARGET_TIMEOUT_MS = 3000;

/**
 * The `?setting=` a section was opened to, for its rows' `useSettingsTarget`.
 * The parameter is dropped once the row is reached (or doesn't turn up), so
 * going back doesn't flash it again and choosing it again does.
 */
function useSectionTarget(): SettingsTargetState {
	const navigate = useNavigate();
	const { setting } = useSearch({ strict: false }) as { setting?: string };
	const target = setting ?? null;
	// Drop only `setting`: a section's own parameters (a drill-down view) stay.
	const onReached = () => {
		void navigate({
			to: ".",
			search: ({ setting: _setting, ...rest }: Record<string, string>) => rest,
			replace: true,
			resetScroll: false,
		} as never);
	};
	useEffect(() => {
		if (target === null) return;
		const timeout = setTimeout(onReached, TARGET_TIMEOUT_MS);
		return () => clearTimeout(timeout);
	}, [target, onReached]);
	return { target, onReached };
}

/** `/settings/<id>`: the contributed section, with its title and description as header defaults. */
export function SettingsSectionRoute() {
	const { section: sectionId = "" } = useParams({ strict: false }) as { section?: string };
	const section = useSettingsSections().find((candidate) => candidate.id === sectionId);
	const target = useSectionTarget();
	useEffect(() => {
		if (section) writeLastSettingsSection(section.id);
	}, [section]);

	if (!section) {
		return (
			<SectionFrame>
				<SettingsPageHeader
					title="Section not found"
					titleQaId="settings-section-not-found"
					description={
						<>
							No plugin provides a settings section named{" "}
							<code className="bg-muted rounded-sm px-1">{sectionId}</code>.
						</>
					}
				/>
			</SectionFrame>
		);
	}
	return (
		<SectionFrame>
			<SettingsSectionProvider
				value={{
					title: section.metadata.title,
					...(section.metadata.description ? { description: section.metadata.description } : {}),
				}}
			>
				<SettingsTargetProvider value={target}>
					<RenderContribution contribution={section} select={selectComponent} />
				</SettingsTargetProvider>
			</SettingsSectionProvider>
		</SectionFrame>
	);
}
