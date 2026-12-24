import {
	createContext,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type ComponentProps,
	type ReactNode,
	type Ref,
} from "react";
import { createPortal } from "react-dom";
import { ArrowUpRightIcon, XIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";
import { DialogClose } from "@kilo-desktop/ui/components/dialog";
import { useStableValue } from "@kilo-desktop/ui/hooks/use-stable";
import { scrollIntoNearestView } from "@kilo-desktop/ui/lib/scroll-into-view";
import { cn } from "@kilo-desktop/ui/lib/utils";

export type SettingsSectionInfo = {
	title: string;
	description?: ReactNode;
};

const SettingsSectionContext = createContext<SettingsSectionInfo | null>(null);

/** Shell-only: supplies the mounted section's manifest title and description. */
export const SettingsSectionProvider = SettingsSectionContext.Provider;

export type SettingsHeaderSlots = {
	/** Where the current page's title (and a badge beside it) goes: the breadcrumbs' last crumb. */
	title: HTMLElement | null;
	/** Atop the page's content. */
	description: HTMLElement | null;
	actions: HTMLElement | null;
};

const SettingsHeaderSlotsContext = createContext<SettingsHeaderSlots | null>(null);

/** Renders the page title and actions in the dialog header instead of the scroll area. */
export const SettingsHeaderSlotsProvider = SettingsHeaderSlotsContext.Provider;

export const SETTINGS_DIALOG_CLASS =
	"top-[calc(50%+var(--shell-titlebar-height,2.5rem)/2)] flex h-[min(50rem,calc(100dvh-var(--shell-titlebar-height,2.5rem)-4rem))] w-[min(64rem,calc(100vw-4rem))] max-w-none gap-0 overflow-hidden p-0 [--settings-surface:var(--dialog-surface)] data-open:animate-none! sm:max-w-none";

export const SETTINGS_SEARCH_CLASS =
	"[&_[data-sidebar=search]]:bg-foreground/[0.05] hover:[&_[data-sidebar=search]]:bg-foreground/[0.07] focus-within:[&_[data-sidebar=search]]:bg-foreground/[0.08] focus-within:[&_[data-sidebar=search]]:ring-foreground/15 [&_[data-sidebar=search]]:gap-2 [&_[data-sidebar=search]]:rounded-lg focus-within:[&_[data-sidebar=search]]:ring-1";

/** Settings labels use & but users may type either spelling. */
export function settingsSearchText(text: string) {
	return text.toLowerCase().replaceAll("&", " and ").trim().replace(/\s+/g, " ");
}

export function matchesSettingsLabel(label: string, needle: string) {
	return settingsSearchText(label).includes(needle);
}

export function GlobalSettingsButton({
	label,
	onClick,
	...props
}: {
	label: string;
	onClick: () => void;
	"data-qa-id"?: string;
}) {
	return (
		<Button
			{...props}
			type="button"
			variant="ghost"
			size="icon-xs"
			className="text-muted-foreground hover:text-foreground -my-1 size-5 align-middle"
			aria-label={label}
			title={label}
			onClick={onClick}
		>
			<ArrowUpRightIcon aria-hidden />
		</Button>
	);
}

/** The fixed header and scrollable column shared by app and workspace settings. */
export function SettingsPageFrame({
	children,
	breadcrumbs,
	scroller,
}: {
	children: ReactNode;
	breadcrumbs?: (titleSlot: (element: HTMLElement | null) => void) => ReactNode;
	scroller?: Ref<HTMLDivElement>;
}) {
	const [title, setTitle] = useState<HTMLElement | null>(null);
	const [description, setDescription] = useState<HTMLElement | null>(null);
	const [actions, setActions] = useState<HTMLElement | null>(null);
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col" data-qa-id="settings-page">
			<header className="flex shrink-0 items-center justify-between gap-4 pt-3 pr-7 pb-1.5 pl-4">
				<div className="flex min-h-8 min-w-0 flex-1 items-center pl-4">
					{breadcrumbs ? (
						breadcrumbs(setTitle)
					) : (
						<div
							ref={setTitle}
							className="text-foreground flex min-w-0 items-center gap-2 text-sm font-semibold"
						/>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<div ref={setActions} className="peer flex shrink-0 items-center gap-2 empty:hidden" />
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
				<div className="flex min-w-0 flex-1 flex-col has-[[data-settings-fill]]:min-h-0">
					<div
						ref={setDescription}
						className="text-muted-foreground mb-4 min-w-0 pl-4 text-sm leading-normal text-pretty empty:hidden"
					/>
					<SettingsHeaderSlotsProvider value={{ title, description, actions }}>
						{children}
					</SettingsHeaderSlotsProvider>
				</div>
			</div>
		</div>
	);
}

/**
 * Page header for a settings section. Every section renders one as the first
 * child of its root, so all settings pages share one heading style. Title
 * defaults to the section's manifest entry; pass `title` to override (a
 * drill-down view), and pass `description` when a drill-down or error view
 * needs subtitle text. `leading` renders left of the title (a back button),
 * `children` beside it (a badge), and `actions` on the right (page-level
 * buttons).
 *
 * In the Settings modal it renders into the modal's frame instead: the title
 * becomes the breadcrumbs' last crumb, `actions` sit beside the close button,
 * `description` heads the page when provided, and `leading` is left out since
 * the breadcrumbs lead back.
 */
export function SettingsPageHeader({
	title,
	description,
	titleQaId = "settings-section-heading",
	descriptionQaId = "settings-section-description",
	leading,
	actions,
	children,
}: {
	title?: string | undefined;
	description?: ReactNode;
	titleQaId?: string | undefined;
	descriptionQaId?: string | undefined;
	leading?: ReactNode;
	actions?: ReactNode;
	children?: ReactNode;
}) {
	const section = useContext(SettingsSectionContext);
	const slots = useContext(SettingsHeaderSlotsContext);
	const displayedTitle = title ?? section?.title;
	const displayedDescription = description;

	if (slots) {
		return (
			<>
				{slots.title
					? createPortal(
							<>
								<h1 className="min-w-0 truncate" data-qa-id={titleQaId}>
									{displayedTitle}
								</h1>
								{children}
							</>,
							slots.title,
						)
					: null}
				{slots.description && displayedDescription
					? createPortal(
							<p data-qa-id={descriptionQaId}>{displayedDescription}</p>,
							slots.description,
						)
					: null}
				{slots.actions && actions
					? createPortal(
							<div className="flex items-center gap-2" data-qa-id="settings-section-actions">
								{actions}
							</div>,
							slots.actions,
						)
					: null}
			</>
		);
	}

	return (
		<header className="flex min-w-0 shrink-0 items-start justify-between gap-4 px-4">
			<div className="min-w-0">
				<div className="flex min-w-0 items-center gap-2">
					{leading}
					<h1 className="truncate text-base font-semibold tracking-tight" data-qa-id={titleQaId}>
						{displayedTitle}
					</h1>
					{children}
				</div>
				{displayedDescription ? (
					<p
						className="text-muted-foreground mt-1 text-sm leading-normal text-pretty break-words"
						data-qa-id={descriptionQaId}
					>
						{displayedDescription}
					</p>
				) : null}
			</div>
			{actions ? (
				<div className="flex shrink-0 items-center gap-2" data-qa-id="settings-section-actions">
					{actions}
				</div>
			) : null}
		</header>
	);
}

export type SettingsTargetState = {
	/** The `kilo.shell/setting` contribution key Settings was opened to, if any. */
	target: string | null;
	/** Called once the target's row has been scrolled to. */
	onReached: () => void;
};

const NO_TARGET: SettingsTargetState = { target: null, onReached: () => {} };
const SettingsTargetContext = createContext<SettingsTargetState>(NO_TARGET);

/** Shell-only: supplies the setting Settings search (or `openSettings`) jumped to. */
export const SettingsTargetProvider = SettingsTargetContext.Provider;

// An outline, so the flash works over any row background and leaves its layout alone.
const RING = { outlineStyle: "solid", outlineWidth: "2px", outlineOffset: "-2px" };
const HIGHLIGHT: Keyframe[] = [
	{ ...RING, outlineColor: "var(--color-ring)" },
	{ ...RING, outlineColor: "var(--color-ring)", offset: 0.6 },
	{ ...RING, outlineColor: "transparent" },
];
const FOCUSABLE =
	'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Marks the row a `kilo.shell/setting` lives in, by its contribution key
 * (`kilo.shell/theme`): spread the result on the row's root element. When
 * Settings is opened to that setting, the row scrolls into view, flashes, and
 * its first control takes focus.
 */
export function useSettingsTarget(setting: string) {
	const { target, onReached } = useContext(SettingsTargetContext);
	const [element, setElement] = useState<HTMLElement | null>(null);
	useEffect(() => {
		if (!element || target !== setting) return;
		const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		scrollIntoNearestView(element, { block: "center" });
		element.animate(HIGHLIGHT, { duration: reduceMotion ? 1 : 2000, easing: "ease-out" });
		element.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
		onReached();
	}, [element, target, setting, onReached]);
	return { ref: setElement, "data-setting": setting } as const;
}

export type SettingsSectionProps = Omit<ComponentProps<"section">, "title"> & {
	title?: ReactNode;
	actions?: ReactNode;
	headingId?: string;
};

/**
 * Standard Settings section container: single-line subordinate `12px` muted
 * label aligned to card inner padding (`px-4`, or `pl-4` when trailing
 * `actions` flush-align to the card's right edge) with `gap-2` vertical rhythm.
 */
export function SettingsSection({
	title,
	actions,
	headingId,
	className,
	children,
	...props
}: SettingsSectionProps) {
	const generatedId = useId();
	const id = headingId ?? (title ? generatedId : undefined);
	return (
		<section
			aria-labelledby={id}
			className={cn("flex min-w-0 flex-col gap-2", className)}
			{...props}
		>
			{title || actions ? (
				<div
					className={cn(
						"flex min-w-0 items-center justify-between gap-4",
						actions ? "pl-4" : "px-4",
					)}
				>
					{title ? (
						<h2 id={id} className="text-muted-foreground text-xs font-medium">
							{title}
						</h2>
					) : null}
					{actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
				</div>
			) : null}
			{children}
		</section>
	);
}

/** A `<div>` marking the row a `kilo.shell/setting` lives in; see `useSettingsTarget`. */
export function SettingsTarget({ setting, ...props }: ComponentProps<"div"> & { setting: string }) {
	return <div {...props} {...useSettingsTarget(setting)} />;
}

export type SettingsCrumb = {
	label: string;
	/** Goes back to this step; the last crumb (the current page) needs none. */
	onSelect?: () => void;
};

export type SettingsTrail = {
	/** Steps below the section, the current page last. */
	crumbs: readonly SettingsCrumb[];
	/** Goes back to the section's own page; the shell navigates to it when absent. */
	onSectionSelect?: () => void;
};

/** Shell-only: where the mounted section reports the steps it has drilled into. */
export type SettingsTrailStore = {
	get: () => SettingsTrail | null;
	set: (trail: SettingsTrail | null) => void;
	subscribe: (listener: () => void) => () => void;
};

export function createSettingsTrailStore(): SettingsTrailStore {
	let trail: SettingsTrail | null = null;
	const listeners = new Set<() => void>();
	return {
		get: () => trail,
		set: (next) => {
			trail = next;
			for (const listener of listeners) listener();
		},
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

const SettingsTrailContext = createContext<SettingsTrailStore | null>(null);

/** Shell-only: collects the breadcrumbs a section adds below its own. */
export const SettingsTrailProvider = SettingsTrailContext.Provider;

/**
 * Adds the steps a section has drilled into (an environment, a catalog
 * model) to the Settings breadcrumbs, below the section's own crumb. Pass
 * `[]` on the section's top page. Crumb handlers may change every render;
 * the breadcrumbs always call the latest.
 */
export function useSettingsBreadcrumbs(
	crumbs: readonly SettingsCrumb[],
	options: { onSectionSelect?: () => void } = {},
): void {
	const store = useContext(SettingsTrailContext);
	const latest = useRef({ crumbs, options });
	useLayoutEffect(() => {
		latest.current = { crumbs, options };
	});
	// What the breadcrumbs show (labels, and which crumbs can be chosen), kept
	// by content so new handler identities don't re-register the trail.
	const shape = useStableValue(
		{
			crumbs: crumbs.map((crumb) => ({ label: crumb.label, selectable: !!crumb.onSelect })),
			sectionSelectable: !!options.onSectionSelect,
		},
		(previous, next) => JSON.stringify(previous) === JSON.stringify(next),
	);
	useLayoutEffect(() => {
		if (!store) return;
		store.set({
			crumbs: shape.crumbs.map((crumb, index) =>
				crumb.selectable
					? { label: crumb.label, onSelect: () => latest.current.crumbs[index]?.onSelect?.() }
					: { label: crumb.label },
			),
			...(shape.sectionSelectable
				? { onSectionSelect: () => latest.current.options.onSectionSelect?.() }
				: {}),
		});
		return () => store.set(null);
	}, [store, shape]);
}
