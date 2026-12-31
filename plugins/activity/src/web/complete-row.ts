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
			// One short list row, once: the rows below must follow it as it closes, which a transform can't do.
			// react-doctor-disable-next-line react-doctor/no-layout-property-animation
			height: [`${row.offsetHeight}px`, "0px"],
			// react-doctor-disable-next-line react-doctor/no-layout-property-animation
			marginBottom: ["0px", `-${gap}`],
			opacity: [1, 0],
			overflow: ["clip", "clip"],
		},
		timing,
	);
}

/** The main button of every row in the tab `within` is in, across its sections. */
export function rowButtons(within: HTMLElement): HTMLButtonElement[] {
	const panel = within.closest('[role="tabpanel"]');
	return [...(panel?.querySelectorAll<HTMLButtonElement>("[data-item-main]") ?? [])];
}

/** Someone checking items off by keyboard goes on from the next one, in the same section if any. */
export function passFocusOn(row: HTMLElement) {
	if (!row.querySelector(":focus-visible")) return;
	const rows = rowButtons(row).map((button) => button.closest("li"));
	const index = rows.findIndex((other) => other === row);
	const neighbour =
		row.nextElementSibling ?? row.previousElementSibling ?? rows[index + 1] ?? rows[index - 1];
	neighbour?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
}
