import { useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { TooltipProvider } from "@kilo-desktop/ui/components/tooltip";

import {
	FocusRail,
	FocusRailButton,
	type FocusRailProps,
	type FocusRailTarget,
} from "./focus-rail";

function Transcript(props: Pick<FocusRailProps, "onFocusFrom" | "renderActions">) {
	const [host, setHost] = useState<HTMLDivElement | null>(null);
	return (
		<TooltipProvider>
			<div ref={setHost} style={{ position: "relative", width: 600, padding: 40 }}>
				<div data-reading-surface="reply">
					<div className="aui-md">
						<p>First paragraph.</p>
						<p>Second paragraph.</p>
						<p>Third paragraph.</p>
					</div>
				</div>
				<p>Not reading text.</p>
				<FocusRail host={host} {...props} shortcut="⌘⇧F" />
			</div>
		</TooltipProvider>
	);
}

const LONG_PARAGRAPH =
	"A long paragraph that wraps over several lines, so the pointer can leave the column " +
	"well below the rail: it keeps going with more words about reading in Focus, the rail " +
	"that offers it, and the column it sits beside, until it fills a few lines of text.";

/** A centred transcript column with inner padding (like aui_thread-column + aui_assistant-message-content). */
function CentredTranscript({ onFocusFrom }: { onFocusFrom: (target: FocusRailTarget) => void }) {
	const [host, setHost] = useState<HTMLDivElement | null>(null);
	return (
		<TooltipProvider>
			<div data-qa-id="pane" style={{ width: 800, display: "flex", justifyContent: "center" }}>
				<div
					ref={setHost}
					data-qa-id="column"
					style={{ position: "relative", width: 600, paddingInline: 4 }}
				>
					<div style={{ paddingInline: 8 }}>
						<div data-reading-surface="reply">
							<div className="aui-md">
								<p>{LONG_PARAGRAPH}</p>
							</div>
						</div>
					</div>
					<FocusRail host={host} onFocusFrom={onFocusFrom} placement="outside" />
				</div>
			</div>
		</TooltipProvider>
	);
}

afterEach(cleanup);

describe("FocusRail", () => {
	it("leaves no bridge or default action when the renderer returns nothing", async () => {
		render(<Transcript renderActions={() => null} onFocusFrom={() => {}} />);
		await page.getByText("First paragraph.").hover();
		await expect.element(page.getByTestId("focus-rail")).not.toBeInTheDocument();
		await expect.element(page.getByTestId("focus-rail-bridge")).not.toBeInTheDocument();
	});

	it("keeps keyboard focus across pointer exit and dismisses on Escape or outside press", async () => {
		render(
			<Transcript
				renderActions={(_, dismiss) => (
					<FocusRailButton title="Quote" qaId="quote" onClick={dismiss} />
				)}
			/>,
		);
		const quote = page.getByTestId("quote");
		await page.getByText("First paragraph.").hover();
		await userEvent.tab();
		await expect.element(quote).toHaveFocus();
		await page.getByText("Not reading text.").hover();
		await expect.element(quote).toHaveFocus();
		await userEvent.keyboard("{Escape}");
		await expect.element(quote).not.toBeInTheDocument();
		await page.getByText("Third paragraph.").hover();
		await expect.element(quote).toBeVisible();
		document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		await expect.element(quote).not.toBeInTheDocument();
	});

	it("fits a long stack inside a clipped pane and scrolls actions without changing targets", async () => {
		const indices: number[] = [];
		function Pane() {
			const [host, setHost] = useState<HTMLDivElement | null>(null);
			return (
				<TooltipProvider>
					<div data-qa-id="pane" style={{ overflow: "auto", width: 300, height: 100 }}>
						<div ref={setHost} style={{ position: "relative", width: 240 }}>
							<div data-reading-surface="reply" className="aui-md">
								<p style={{ height: 64 }}>First block</p>
								<p>Last block</p>
								<p style={{ height: 300 }}>More content</p>
							</div>
							<FocusRail
								host={host}
								placement="outside"
								renderActions={({ index }) =>
									["Copy paragraph", "Quote paragraph", "Add annotation", "Save paragraph"].map(
										(title) => (
											<FocusRailButton
												key={title}
												title={title}
												qaId={title}
												onClick={() => indices.push(index)}
											/>
										),
									)
								}
							/>
						</div>
					</div>
				</TooltipProvider>
			);
		}
		render(<Pane />);
		await page.getByText("Last block").hover();
		const pane = page.getByTestId("pane").element().getBoundingClientRect();
		const rail = page.getByTestId("focus-rail").element();
		await expect
			.poll(() => {
				const box = rail.getBoundingClientRect();
				return box.top >= pane.top && box.bottom <= pane.bottom && box.right <= pane.right;
			})
			.toBe(true);
		expect(rail.scrollHeight).toBeGreaterThan(rail.clientHeight);
		expect(rail.getBoundingClientRect().left).toBeGreaterThanOrEqual(
			page.getByText("Last block").element().getBoundingClientRect().right,
		);
		await page.getByRole("button", { name: "Copy paragraph" }).hover();
		rail.scrollTop = rail.scrollHeight;
		await page.getByRole("button", { name: "Save paragraph" }).click();
		expect(indices).toEqual([1]);
		const scroller = page.getByTestId("pane").element() as HTMLElement;
		scroller.style.width = "400px";
		await expect.poll(() => rail.getBoundingClientRect().width).toBeGreaterThan(60);
		scroller.scrollTop = 120;
		await expect.element(page.getByTestId("focus-rail")).not.toBeInTheDocument();
	});

	it("replaces the standalone action and lets a keyboard action dismiss its target", async () => {
		const indices: number[] = [];
		render(
			<Transcript
				onFocusFrom={() => indices.push(-1)}
				renderActions={(target, dismiss) => (
					<>
						<FocusRailButton title="Unavailable" disabled qaId="disabled" onClick={dismiss} />
						<FocusRailButton
							title="Quote"
							icon={<span>Q</span>}
							qaId="quote"
							onClick={() => {
								indices.push(target.index);
								dismiss();
							}}
						/>
					</>
				)}
			/>,
		);
		await page.getByText("Second paragraph.").hover();
		await expect.element(page.getByTestId("disabled")).toBeDisabled();
		await expect.element(page.getByTestId("focus-rail-button")).not.toBeInTheDocument();
		const quote = page.getByRole("button", { name: "Quote" });
		await expect.element(quote).toHaveTextContent("QQuote");
		await userEvent.tab();
		await expect.element(quote).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		expect(indices).toEqual([1]);
		await expect.element(page.getByTestId("focus-rail")).not.toBeInTheDocument();
	});

	it("follows the hovered paragraph and enters Reading Mode at that exact block", async () => {
		const targets: FocusRailTarget[] = [];
		render(<Transcript onFocusFrom={(target) => targets.push(target)} />);
		await expect.element(page.getByTestId("focus-rail")).not.toBeInTheDocument();

		await page.getByText("First paragraph.").hover();

		const rail = page.getByTestId("focus-rail");
		await expect.element(rail).toBeVisible();
		const firstBox = page.getByText("First paragraph.").element().getBoundingClientRect();
		const firstRailMid =
			(rail.element().getBoundingClientRect().top + rail.element().getBoundingClientRect().bottom) /
			2;
		expect(firstRailMid).toBeGreaterThanOrEqual(firstBox.top - 2);
		expect(firstRailMid).toBeLessThanOrEqual(firstBox.bottom + 2);

		await page.getByText("Third paragraph.").hover();
		const thirdBox = page.getByText("Third paragraph.").element().getBoundingClientRect();
		await expect
			.poll(() => {
				const box = rail.element().getBoundingClientRect();
				return (box.top + box.bottom) / 2;
			})
			.toBeGreaterThanOrEqual(thirdBox.top - 2);

		await page.getByRole("button", { name: "Read from here" }).click();

		expect(targets).toHaveLength(1);
		expect(targets[0]!.index).toBe(2);
		expect(targets[0]!.surface.dataset.readingSurface).toBe("reply");
	});

	it("updates target block when the text scrolls under the pointer", async () => {
		const targets: FocusRailTarget[] = [];
		function ScrollTarget() {
			const [host, setHost] = useState<HTMLDivElement | null>(null);
			return (
				<TooltipProvider>
					<div data-qa-id="scroller" style={{ height: 200, overflowY: "auto", width: 600 }}>
						<div ref={setHost} style={{ position: "relative" }}>
							<div data-reading-surface="reply">
								<div className="aui-md">
									{Array.from({ length: 30 }, (_, index) => (
										<p key={index}>Paragraph {index + 1}.</p>
									))}
								</div>
							</div>
							<FocusRail host={host} onFocusFrom={(target) => targets.push(target)} />
						</div>
					</div>
				</TooltipProvider>
			);
		}
		render(<ScrollTarget />);
		await page.getByText("Paragraph 2.").hover();
		await expect.element(page.getByTestId("focus-rail")).toBeVisible();

		const scroller = page.getByTestId("scroller").element();
		scroller.scrollTop = 240;

		await expect
			.poll(() => {
				const box = page.getByTestId("focus-rail").element().getBoundingClientRect();
				const scrollerBox = scroller.getBoundingClientRect();
				return box.top >= scrollerBox.top - 2 && box.bottom <= scrollerBox.bottom + 2;
			})
			.toBe(true);
		await page.getByRole("button", { name: "Read from here" }).click();
		expect(targets[0]!.index).toBeGreaterThan(2);
	});

	it("stays while the pointer sweeps across padded wrappers and past the column's edge to the outside rail", async () => {
		await page.viewport(900, 600);
		const targets: FocusRailTarget[] = [];
		render(<CentredTranscript onFocusFrom={(target) => targets.push(target)} />);
		const paragraph = page.getByText(LONG_PARAGRAPH);
		const text = paragraph.element().getBoundingClientRect();
		const lowerLine = text.height - 6;
		expect(lowerLine).toBeGreaterThan(30);

		await userEvent.hover(paragraph, { position: { x: text.width - 4, y: lowerLine } });
		await expect.element(page.getByTestId("focus-rail")).toBeVisible();
		const surface = document.querySelector("[data-reading-surface]")!.getBoundingClientRect();
		const rail = page.getByTestId("focus-rail").element().getBoundingClientRect();
		const y = (rail.top + rail.bottom) / 2;
		for (let x = surface.right - 2; x <= rail.left + 8; x += 2) {
			const el = document.elementFromPoint(x, y);
			expect(el).not.toBeNull();
			el!.dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y, buttons: 0 }),
			);
			await expect.element(page.getByTestId("focus-rail")).toBeVisible();
		}

		await page.getByRole("button", { name: "Read from here" }).click();

		expect(targets.map(({ index }) => index)).toEqual([0]);
	});

	// In the app the tooltip slides in from the right, over the button under the pointer: if it
	// took the pointer, the host would see the pointer leave and drop the rail.
	it("stays while the pointer rests on the button, its tooltip never taking the pointer", async () => {
		const targets: FocusRailTarget[] = [];
		render(<CentredTranscript onFocusFrom={(target) => targets.push(target)} />);
		const paragraph = page.getByText(LONG_PARAGRAPH);
		await userEvent.hover(paragraph, { position: { x: 20, y: 6 } });
		const button = page.getByRole("button", { name: "Read from here" });
		await expect.element(button).toBeVisible();

		await userEvent.hover(button);
		const tooltip = () => document.querySelector<HTMLElement>('[data-slot="tooltip-content"]');
		await expect.poll(tooltip).not.toBeNull();

		expect(getComputedStyle(tooltip()!).pointerEvents).toBe("none");
		await expect.element(page.getByTestId("focus-rail")).toBeVisible();
		await button.click();
		expect(targets.map(({ index }) => index)).toEqual([0]);
	});

	it("fires onFocusFrom even with pointer jitter during click and across the full circular button", async () => {
		await page.viewport(900, 600);
		const targets: FocusRailTarget[] = [];
		render(<CentredTranscript onFocusFrom={(target) => targets.push(target)} />);
		await page.getByText(LONG_PARAGRAPH).hover();
		const rail = page.getByTestId("focus-rail").element();
		const button = page.getByRole("button", { name: "Read from here" }).element();
		const railBox = rail.getBoundingClientRect();
		const btnBox = button.getBoundingClientRect();

		// Expanded 38x38 hit target around the 32px visual circle (no dead outer rim)
		expect(Math.round(btnBox.width)).toBe(38);
		expect(Math.round(btnBox.height)).toBe(38);
		expect(Math.round(btnBox.width)).toBe(Math.round(railBox.width));
		expect(Math.round(btnBox.height)).toBe(Math.round(railBox.height));
		const rim = document.elementFromPoint(railBox.left + 1, railBox.top + railBox.height / 2);
		expect(rim?.closest("button")).toBe(button);

		// 1px pointer movement while pressing down on the button must not hide/unmount it before click
		const cx = btnBox.left + btnBox.width / 2;
		const cy = btnBox.top + btnBox.height / 2;
		button.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, clientX: cx, clientY: cy, buttons: 1 }),
		);
		button.dispatchEvent(
			new PointerEvent("pointermove", { bubbles: true, clientX: cx + 1, clientY: cy, buttons: 1 }),
		);
		await expect.element(page.getByTestId("focus-rail")).toBeVisible();
		button.dispatchEvent(
			new PointerEvent("pointerup", { bubbles: true, clientX: cx + 1, clientY: cy, buttons: 0 }),
		);
		button.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: cx + 1, clientY: cy }));

		expect(targets.map(({ index }) => index)).toEqual([0]);
	});

	it("stays away from text outside reading surfaces", async () => {
		render(<Transcript onFocusFrom={() => {}} />);

		await page.getByText("Not reading text.").hover();

		await expect.element(page.getByTestId("focus-rail")).not.toBeInTheDocument();
	});
});
