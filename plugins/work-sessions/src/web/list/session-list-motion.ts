/*
 * Motion for a section of the session list opening or closing.
 *
 * The list is virtualized: every entry is an absolutely positioned item at
 * `translateY(start)`, and a closed section's rows are not rendered at all.
 * So rather than animating a section's height, toggling one
 *   1. briefly lets items transition their transform (`beginSectionMotion`),
 *      so the entries below glide to their new place instead of jumping;
 *   2. on open, fades the section's new rows in from just above, one after
 *      another (`revealSection`).
 * The transition is on only for that moment: left on, it would also animate
 * the virtualizer's measurement corrections while the person scrolls.
 * Closing rows leave at once while the rows below glide up into their place.
 * Sessions that change section on their own (live status) glide to their new
 * place (`playReorder`). Changing the view (grouping, ordering, filters)
 * rebuilds every row's place and shape at once, so the list crossfades in
 * place instead (`playViewChange`): gliding every row would chase heights the
 * virtualizer has only estimated, and jump when they are measured. Reduced
 * motion skips all of it.
 */

const MOVE_MS = 170;
const EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const REVEAL_MS = 150;
const REVEAL_STAGGER_MS = 12;
/** Rows past this many share the last delay, so long sections don't trickle in. */
const MAX_STAGGERED_ROWS = 8;

function prefersReducedMotion(): boolean {
	return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

const settleTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** Lets the list's items glide to their next positions for one toggle. */
export function beginSectionMotion(list: HTMLElement | null): void {
	if (!list || prefersReducedMotion()) return;
	list.style.setProperty("--session-list-move", `transform ${MOVE_MS}ms ${EASING}`);
	clearTimeout(settleTimers.get(list));
	settleTimers.set(
		list,
		setTimeout(() => list.style.removeProperty("--session-list-move"), MOVE_MS + 80),
	);
}

const REORDER_MS = 260;

/**
 * When live status moves sessions between sections (Working → Done, into
 * Needs attention…), glides every rendered item from its previous offset to
 * its new one, the moved sessions on top, and fades in items that are new
 * (a section header appearing for its first session). Offsets come from the
 * virtualizer's measurements, so a session moving in from off-screen still
 * travels from where it was.
 */
export function playReorder(
	list: HTMLElement | null,
	before: ReadonlyMap<string, number>,
	after: ReadonlyMap<string, number>,
	moved: ReadonlySet<string>,
): void {
	if (!list || prefersReducedMotion()) return;
	for (const item of list.querySelectorAll<HTMLElement>("[data-entry-key]")) {
		const key = item.dataset.entryKey ?? "";
		const to = after.get(key);
		if (to === undefined || typeof item.animate !== "function") continue;
		const from = before.get(key);
		if (from === undefined) {
			item.firstElementChild?.animate([{ opacity: 0 }, { opacity: 1 }], {
				duration: REORDER_MS,
				easing: EASING,
				fill: "backwards",
			});
			continue;
		}
		if (Math.abs(from - to) < 0.5) continue;
		if (moved.has(key)) item.style.zIndex = "1";
		// Animates the item's own positioning transform; its inline value takes over at the end.
		const animation = item.animate(
			[{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }],
			{ duration: REORDER_MS, easing: EASING },
		);
		const settle = () => item.style.removeProperty("z-index");
		animation.addEventListener("finish", settle);
		animation.addEventListener("cancel", settle);
	}
}

/** Fades in the rows of the section that just opened. */
export function revealSection(list: HTMLElement | null, sectionKey: string): void {
	if (!list || prefersReducedMotion()) return;
	const rows = list.querySelectorAll<HTMLElement>(`[data-section-key="${CSS.escape(sectionKey)}"]`);
	rows.forEach((row, index) => {
		if (typeof row.firstElementChild?.animate !== "function") return;
		// The item's own transform positions it, so animate its content instead.
		row.firstElementChild.animate(
			[
				{ opacity: 0, transform: "translateY(-6px)" },
				{ opacity: 1, transform: "translateY(0)" },
			],
			{
				duration: REVEAL_MS,
				delay: Math.min(index, MAX_STAGGERED_ROWS) * REVEAL_STAGGER_MS,
				easing: EASING,
				fill: "backwards",
			},
		);
	});
}

const VIEW_CHANGE_MS = 180;

/** Fades the list's new arrangement in after the view changes. */
export function playViewChange(content: HTMLElement | null): void {
	if (!content || prefersReducedMotion() || typeof content.animate !== "function") return;
	content.animate(
		[
			{ opacity: 0, transform: "translateY(-4px)" },
			{ opacity: 1, transform: "translateY(0)" },
		],
		{ duration: VIEW_CHANGE_MS, easing: EASING },
	);
}
