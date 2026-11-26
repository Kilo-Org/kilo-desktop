import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { XIcon } from "lucide-react";

import { RenderContribution } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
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
} from "@kilo-desktop/ui/components/settings-page-header";

import type { SettingsSectionImplementation } from "../../contracts";
import {
	readLastSettingsSection,
	resolveLandingSection,
	useSettingsGroups,
	useSettingsSections,
	writeLastSettingsSection,
} from "./sections";
import { SettingsSidebar } from "./SettingsSidebar";

const selectComponent = (implementation: SettingsSectionImplementation) => implementation.component;

/**
 * Settings, a modal over the home view at `/settings/<section>`: the section
 * rail on the left and the section on the right. It is the shared
 * DialogContent, so it looks and dismisses like every other modal; closing
 * animates out, then returns to "/".
 */
export function SettingsLayout() {
	const navigate = useNavigate();
	const popup = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(true);
	// The modal paints and starts animating before the section renders.
	const contentReady = useDeferredValue(true, false);

	return (
		<Dialog
			open={open}
			// Focus trap without Base UI's scroll lock: the shell never scrolls the document, and the
			// lock rewrites <html>/<body> overflow, relaying out the whole app on open and close.
			modal="trap-focus"
			onOpenChange={(next) => {
				if (next) return;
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
				initialFocus={popup}
				aria-label="Settings"
				showCloseButton={false}
				data-qa-id="settings-modal"
				className="top-[calc(50%+var(--shell-titlebar-height,2.5rem)/2)] flex h-[min(60rem,calc(100dvh-var(--shell-titlebar-height,2.5rem)-2rem))] w-[min(80rem,calc(100vw-2rem))] max-w-none gap-0 overflow-hidden p-0 sm:max-w-none"
			>
				<SettingsSidebar />
				<div className="flex min-h-0 min-w-0 flex-1 flex-col" data-qa-id="settings-page">
					<header className="flex h-12 shrink-0 items-center justify-end px-2">
						<DialogClose
							aria-label="Close settings"
							data-qa-id="settings-close"
							render={<Button variant="ghost" size="icon-sm" />}
						>
							<XIcon />
						</DialogClose>
					</header>
					<div className="flex min-h-0 flex-1 [scrollbar-gutter:stable] flex-col overflow-x-hidden overflow-y-auto px-6 pb-6">
						{contentReady ? <Outlet /> : null}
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
		<div className="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col has-[[data-settings-fill]]:min-h-0">
			{children}
		</div>
	);
}

/** `/settings/<id>`: the contributed section, with its title and description as header defaults. */
export function SettingsSectionRoute() {
	const { section: sectionId = "" } = useParams({ strict: false }) as { section?: string };
	const section = useSettingsSections().find((candidate) => candidate.id === sectionId);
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
				<RenderContribution contribution={section} select={selectComponent} />
			</SettingsSectionProvider>
		</SectionFrame>
	);
}
