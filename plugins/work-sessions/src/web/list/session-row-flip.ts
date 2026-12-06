/*
 * Shared-element ("FLIP") motion for a session row folding and unfolding.
 *
 * Each activity tile carries `data-flip-key` (the agent or terminal pane it
 * stands for), identical in the folded stack and in the unfolded rows. Before
 * the row toggles, `captureFlip` records every keyed tile's viewport rect;
 * once the new layout is committed, `playFlip` moves each tile from its old
 * rect to its new one with the Web Animations API, so the stack slides down
 * the left edge into the agent rows on unfold and gathers back on fold.
 *
 * A tile with no counterpart (an agent hidden behind the stack's `+N`, or
 * the `+N` tile itself) names a stand-in with `data-flip-from` and fades in
 * from there. Rects are read in the same frame as the toggle, so scrolling
 * and the virtual list's transforms cannot make them stale. Reduced motion
 * skips the animation entirely.
 */

const FLIP_SELECTOR = "[data-flip-key]";
const DURATION_MS = 380;
const STAGGER_MS = 24;
const EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const REVEAL_SELECTOR = "[data-flip-reveal]";
const REVEAL_DURATION_MS = 260;
const REVEAL_DELAY_MS = 60;
const REVEAL_STAGGER_MS = 30;

export interface FlipSnapshot {
	readonly row: Element;
	readonly rects: ReadonlyMap<string, DOMRect>;
}

/** Records the tiles' positions in the session row holding `from`. */
export function captureFlip(from: Element): FlipSnapshot | null {
	const row = from.closest("[data-session-id]");
	if (!row) return null;
	const rects = new Map<string, DOMRect>();
	for (const tile of row.querySelectorAll<HTMLElement>(FLIP_SELECTOR)) {
		const key = tile.dataset.flipKey;
		if (key && !rects.has(key)) rects.set(key, tile.getBoundingClientRect());
	}
	return { row, rects };
}

function prefersReducedMotion(): boolean {
	return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * Animates the row's tiles from their captured positions to where they are
 * now, and fades in the text marked `data-flip-reveal` (its value orders the
 * stagger). Reveals run only here, so rows the virtual list remounts while
 * scrolling show their text at once.
 */
export function playFlip(snapshot: FlipSnapshot): void {
	if (!snapshot.row.isConnected || prefersReducedMotion()) return;
	const reveals = [...snapshot.row.querySelectorAll<HTMLElement>(REVEAL_SELECTOR)];
	const moves: { tile: HTMLElement; dx: number; dy: number; matched: boolean; index: number }[] =
		[];
	const tiles = [...snapshot.row.querySelectorAll<HTMLElement>(FLIP_SELECTOR)];
	// Read all destination rects before starting any animations to avoid forced layout flushes.
	tiles.forEach((tile, index) => {
		const key = tile.dataset.flipKey ?? "";
		const matched = snapshot.rects.get(key);
		const fallbackKey = tile.dataset.flipFrom;
		const from = matched ?? (fallbackKey ? snapshot.rects.get(fallbackKey) : undefined);
		if (!from || typeof tile.animate !== "function") return;
		const to = tile.getBoundingClientRect();
		const dx = from.left - to.left;
		const dy = from.top - to.top;
		if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
		moves.push({ tile, dx, dy, matched: matched !== undefined, index });
	});
	for (const text of reveals) {
		if (typeof text.animate !== "function") continue;
		const order = Number(text.dataset.flipReveal) || 0;
		text.animate(
			[
				{ opacity: 0, transform: "translateY(-4px)" },
				{ opacity: 1, transform: "translateY(0)" },
			],
			{
				duration: REVEAL_DURATION_MS,
				delay: REVEAL_DELAY_MS + order * REVEAL_STAGGER_MS,
				easing: EASING,
				fill: "backwards",
			},
		);
	}
	for (const { tile, dx, dy, matched, index } of moves) {
		tile.animate(
			[
				{ transform: `translate(${dx}px, ${dy}px)`, opacity: matched ? 1 : 0 },
				{ transform: "translate(0, 0)", opacity: 1 },
			],
			{ duration: DURATION_MS, delay: index * STAGGER_MS, easing: EASING, fill: "backwards" },
		);
	}
}
