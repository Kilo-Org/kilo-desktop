import { useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { ColorSwatchPicker } from "./color-swatch-picker.js";
import { TooltipProvider } from "./tooltip.js";

afterEach(() => {
	cleanup();
});

const SWATCHES = [
	{ value: "theme", label: "Theme", qaId: "swatch-theme" },
	{ value: "blue", label: "Blue", color: "#3b82f6", qaId: "swatch-blue" },
] as const;

function PickerHarness({
	initial = "theme",
	onPicked,
}: {
	initial?: string;
	onPicked?: (value: string) => void;
}) {
	const [value, setValue] = useState(initial);
	const custom = value.startsWith("#") ? value : null;
	const [lastCustom, setLastCustom] = useState<string | null>(custom);
	if (custom !== null && custom !== lastCustom) setLastCustom(custom);
	return (
		<TooltipProvider>
			<ColorSwatchPicker
				aria-label="Accent"
				swatches={SWATCHES}
				value={value}
				onValueChange={(next) => {
					setValue(next);
					onPicked?.(next);
				}}
				custom={{ color: lastCustom, qaId: "swatch-custom" }}
			/>
			<output data-qa-id="picked-value">{value}</output>
		</TooltipProvider>
	);
}

describe("ColorSwatchPicker", () => {
	it("opens the custom color picker popover without changing the active preset until a color is chosen", async () => {
		const { baseElement } = render(<PickerHarness initial="blue" />);
		const screen = page.elementLocator(baseElement);

		await screen.getByTestId("swatch-custom").click();
		await expect.element(page.getByTestId("color-picker-popover")).toBeVisible();
		await expect.element(screen.getByTestId("picked-value")).toHaveTextContent("blue");

		// Expanding a 3-digit shorthand hex on Enter commits the full 6-digit hex.
		const hexInput = page.getByTestId("color-picker-hex");
		await hexInput.fill("#f63");
		await userEvent.keyboard("{Enter}");
		await expect.element(screen.getByTestId("picked-value")).toHaveTextContent("#FF6633");
		await expect.element(hexInput).toHaveValue("#FF6633");

		// Pasting a hex value with surrounding whitespace still parses cleanly.
		await hexInput.fill(" #0ea5e9 ");
		await expect.element(screen.getByTestId("picked-value")).toHaveTextContent("#0EA5E9");
	});

	it("updates color via keyboard on hue and saturation sliders", async () => {
		const { baseElement } = render(<PickerHarness initial="#FF0000" />);
		const screen = page.elementLocator(baseElement);

		await screen.getByTestId("swatch-custom").click();
		const hue = page.getByTestId("color-picker-hue");
		await hue.click();
		await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
		await expect.element(screen.getByTestId("picked-value")).not.toHaveTextContent("#FF0000");

		const beforeArea = screen.getByTestId("picked-value").element().textContent;
		const area = page.getByTestId("color-picker-saturation");
		await area.click();
		await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
		await expect
			.element(screen.getByTestId("picked-value"))
			.not.toHaveTextContent(beforeArea ?? "");
	});

	it("throttles pointer drags, flushes on release, and ignores stale prop echoes mid-drag", async () => {
		const onChange = vi.fn();
		const { baseElement, rerender } = render(
			<TooltipProvider>
				<ColorSwatchPicker
					aria-label="Accent"
					swatches={SWATCHES}
					value="#FF0000"
					onValueChange={onChange}
					custom={{ color: "#FF0000", qaId: "swatch-custom" }}
				/>
			</TooltipProvider>,
		);
		const screen = page.elementLocator(baseElement);
		await screen.getByTestId("swatch-custom").click();

		const area = page.getByTestId("color-picker-saturation").element() as HTMLDivElement;
		const rect = area.getBoundingClientRect();
		const pointerId = 1;
		// Real pointer capture requires an active browser pointer; stub it for synthetic pointer events.
		let captured = false;
		area.setPointerCapture = () => {
			captured = true;
		};
		area.hasPointerCapture = () => captured;

		act(() => {
			fireEvent.pointerDown(area, {
				pointerId,
				clientX: rect.left + rect.width * 0.25,
				clientY: rect.top + rect.height * 0.25,
			});
			fireEvent.pointerMove(area, {
				pointerId,
				clientX: rect.left + rect.width * 0.5,
				clientY: rect.top + rect.height * 0.5,
			});
			fireEvent.pointerMove(area, {
				pointerId,
				clientX: rect.left + rect.width * 0.8,
				clientY: rect.top + rect.height * 0.2,
			});
		});

		// Leading edge emitted once; rapid mid-drag moves wait for throttle or release.
		expect(onChange).toHaveBeenCalledTimes(1);
		const draftMidDrag = (page.getByTestId("color-picker-hex").element() as HTMLInputElement).value;

		// A delayed stale prop echo from an earlier IPC call must not snap the thumb backwards.
		rerender(
			<TooltipProvider>
				<ColorSwatchPicker
					aria-label="Accent"
					swatches={SWATCHES}
					value="#112233"
					onValueChange={onChange}
					custom={{ color: "#112233", qaId: "swatch-custom" }}
				/>
			</TooltipProvider>,
		);
		expect((page.getByTestId("color-picker-hex").element() as HTMLInputElement).value).toBe(
			draftMidDrag,
		);

		act(() => {
			captured = false;
			fireEvent.pointerUp(area, { pointerId });
		});

		// Releasing the pointer flushes the final color immediately.
		expect(onChange).toHaveBeenCalledTimes(2);
		expect(onChange).toHaveBeenLastCalledWith(draftMidDrag);
	});
});
