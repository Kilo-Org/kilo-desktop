import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Kbd } from "./kbd.js";
import {
	TOOLTIP_DELAY_MS,
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "./tooltip.js";

afterEach(async () => {
	vi.useRealTimers();
	await userEvent.unhover(document.body);
	cleanup();
});

const popups = () => [...document.querySelectorAll<HTMLElement>('[data-slot="tooltip-content"]')];

function renderToolbar() {
	const { baseElement } = render(
		<TooltipProvider>
			<div className="flex gap-2 p-8">
				<Tooltip>
					<TooltipTrigger render={<button type="button" data-qa-id="first" />}>
						First
					</TooltipTrigger>
					<TooltipContent>
						First tip <Kbd>⌘1</Kbd>
					</TooltipContent>
				</Tooltip>
				<Tooltip>
					<TooltipTrigger render={<button type="button" data-qa-id="second" />}>
						Second
					</TooltipTrigger>
					<TooltipContent>Second tip</TooltipContent>
				</Tooltip>
			</div>
		</TooltipProvider>,
	);
	return page.elementLocator(baseElement);
}

// Vitest's browser locator wrapper advances fake timers by 50 ms on a real
// interval while an async userEvent action is in flight, which races with
// exact-millisecond delay assertions under coverage or slow CI runners.
function hoverMouse(element: HTMLElement) {
	act(() => {
		fireEvent.pointerEnter(element, { pointerType: "mouse" });
		fireEvent.mouseEnter(element);
		fireEvent.mouseMove(element);
	});
}

describe("Tooltip", () => {
	it("waits for the shared delay on initial hover, then swaps immediately without animation", async () => {
		// Park the pointer away from the p-8 toolbar and arm fake timers before mount
		// so no real hover timer can start if a prior test left the cursor over `first`.
		await userEvent.unhover(document.body);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

		const screen = renderToolbar();
		const first = screen.getByTestId("first").element() as HTMLElement;
		const second = screen.getByTestId("second").element() as HTMLElement;

		hoverMouse(first);
		act(() => {
			vi.advanceTimersByTime(TOOLTIP_DELAY_MS - 1);
		});
		expect(popups()).toHaveLength(0);

		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(popups()).toHaveLength(1);
		expect(popups()[0]).toHaveTextContent("First tip ⌘1");
		expect(popups()[0]).not.toHaveAttribute("data-instant");

		act(() => {
			fireEvent.mouseLeave(first, { relatedTarget: second });
		});
		hoverMouse(second);

		const openPopups = popups().filter((node) => node.hasAttribute("data-open"));
		expect(openPopups).toHaveLength(1);
		expect(openPopups[0]).toHaveTextContent("Second tip");
		expect(openPopups[0]).toHaveAttribute("data-instant", "delay");
		expect(getComputedStyle(openPopups[0]!).transitionProperty).toBe("none");
	});

	it("keeps the tooltip active and swaps content immediately when focus moves between triggers", async () => {
		const screen = renderToolbar();

		await userEvent.tab();
		await expect.element(screen.getByTestId("first")).toHaveFocus();
		await expect
			.poll(() => popups().find((node) => node.hasAttribute("data-open"))?.textContent)
			.toContain("First tip");
		expect(popups().find((node) => node.hasAttribute("data-open"))).toHaveAttribute(
			"data-instant",
			"focus",
		);

		await userEvent.tab();
		await expect.element(screen.getByTestId("second")).toHaveFocus();
		await expect
			.poll(() => {
				const openPopups = popups().filter((node) => node.hasAttribute("data-open"));
				return openPopups.map((node) => node.textContent);
			})
			.toEqual(["Second tip"]);

		const active = popups().find((node) => node.hasAttribute("data-open"))!;
		expect(active).toHaveAttribute("data-instant");
		expect(getComputedStyle(active).transitionProperty).toBe("none");
	});

	it("uses theme popover tokens rather than inverted foreground colors", async () => {
		const screen = renderToolbar();

		await userEvent.hover(screen.getByTestId("first"));
		await expect.poll(() => popups().length).toBe(1);

		const popup = popups()[0]!;
		const arrow = popup.querySelector<HTMLElement>('[data-slot="tooltip-arrow"]')!;
		const kbd = popup.querySelector<HTMLElement>('[data-slot="kbd"]')!;

		expect(popup.className).toContain("bg-popover");
		expect(popup.className).toContain("text-popover-foreground");
		expect(popup.className).not.toContain("bg-foreground");
		expect(popup.className).not.toContain("text-background");

		expect(arrow.className).toContain("bg-popover");
		expect(arrow.className).not.toContain("bg-foreground");

		expect(kbd.className).not.toContain("in-data-[slot=tooltip-content]:text-background");
	});
});
