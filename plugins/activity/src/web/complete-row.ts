/** How a finished row leaves: it is checked and struck through, then closes up. */
const STRIKE_MS = 400;
const CLOSE_MS = 200;
const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

/** Closes the row once it has been struck through. It stays closed until it is removed. */
export function closeRow(row: HTMLElement): Animation {
	const timing = { delay: STRIKE_MS, duration: CLOSE_MS, easing: EASE_OUT, fill: "both" } as const;
	if (matchMedia("(prefers-reduced-motion: reduce)").matches)
		return row.animate({ opacity: [1, 0] }, timing);
	const gap = row.parentElement ? getComputedStyle(row.parentElement).rowGap : "0px";
	return row.animate(
		{
			height: [`${row.offsetHeight}px`, "0px"],
			marginBottom: ["0px", `-${gap}`],
			opacity: [1, 0],
			overflow: ["clip", "clip"],
		},
		timing,
	);
}

/** Someone checking items off by keyboard goes on from the next one. */
export function passFocusOn(row: HTMLElement) {
	if (!row.querySelector(":focus-visible")) return;
	const neighbour = row.nextElementSibling ?? row.previousElementSibling;
	neighbour?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
}
