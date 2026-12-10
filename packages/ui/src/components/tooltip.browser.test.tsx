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

afterEach(() => {
	vi.useRealTimers();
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

describe("Tooltip", () => {
	it("waits for the shared delay on initial hover, then swaps immediately without animation", async () => {
		const screen = renderToolbar();
		const first = screen.getByTestId("first").element();
		const second = screen.getByTestId("second").element();

		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

		act(() => {
			fireEvent.pointerEnter(first, { pointerType: "mouse" });
			fireEvent.mouseEnter(first);
			fireEvent.mouseMove(first);
		});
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
			fireEvent.pointerLeave(first, { pointerType: "mouse", relatedTarget: second });
			fireEvent.mouseLeave(first, { relatedTarget: second });
		});
		// Stays visible across short gaps between adjacent triggers.
		expect(popups().filter((node) => node.hasAttribute("data-open"))).toHaveLength(1);

		act(() => {
			fireEvent.pointerEnter(second, { pointerType: "mouse" });
			fireEvent.mouseEnter(second);
			fireEvent.mouseMove(second);
		});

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
