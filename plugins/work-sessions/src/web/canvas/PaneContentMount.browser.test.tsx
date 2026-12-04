import { render } from "@testing-library/react";
import { Activity, useLayoutEffect, useReducer, useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { PaneColumnMount } from "./PaneColumnMount";
import {
	createPaneContentMountRegistry,
	PaneContentMount,
	PaneContentTarget,
} from "./PaneContentMount";

describe("PaneContentMount", () => {
	it("reattaches a remounted host to a target that stayed mounted", async () => {
		function Harness() {
			const [registry] = useState(createPaneContentMountRegistry);
			const [showContent, setShowContent] = useState(true);

			return (
				<>
					<div ref={(element) => registry.setParking(element)} hidden />
					<button type="button" onClick={() => setShowContent((shown) => !shown)}>
						Toggle content
					</button>
					<PaneContentTarget paneId="terminal" registry={registry} />
					{showContent ? (
						<PaneContentMount paneId="terminal" registry={registry}>
							<div data-pane-content>Terminal content</div>
						</PaneContentMount>
					) : null}
				</>
			);
		}

		const { baseElement } = render(<Harness />);
		const toggle = page.elementLocator(baseElement).getByRole("button", {
			name: "Toggle content",
		});

		await vi.waitFor(() => expect(baseElement.querySelector("[data-pane-content]")).not.toBeNull());
		await toggle.click();
		await vi.waitFor(() => expect(baseElement.querySelector("[data-pane-content]")).toBeNull());
		await toggle.click();
		await vi.waitFor(() => expect(baseElement.querySelector("[data-pane-content]")).not.toBeNull());
	});

	it("restores scroll position before the first paint when unhiding under Activity", async () => {
		function SessionPane() {
			const [registry] = useState(createPaneContentMountRegistry);
			const trackRef = useRef<HTMLDivElement>(null);
			const [version, onColumnReady] = useReducer((count: number) => count + 1, 0);

			useLayoutEffect(() => {
				registry.restoreParked();
			});

			return (
				<div data-version={version}>
					<div ref={(element) => registry.setParking(element)} hidden aria-hidden />
					<PaneContentMount paneId="chat" registry={registry}>
						<div data-scroller style={{ height: 120, overflowY: "auto" }}>
							<div style={{ height: 1200 }}>Long transcript</div>
						</div>
					</PaneContentMount>
					<div ref={trackRef} />
					<PaneColumnMount
						containerRef={trackRef}
						order={0}
						onReady={onColumnReady}
						onBeforeRemove={registry.parkDescendants}
					>
						<div data-version={version}>
							<PaneContentTarget paneId="chat" registry={registry} />
						</div>
					</PaneColumnMount>
				</div>
			);
		}

		function Harness() {
			const [shown, setShown] = useState(true);
			return (
				<>
					<button type="button" onClick={() => setShown((value) => !value)}>
						Toggle activity
					</button>
					<div hidden={!shown} className="contents">
						<Activity mode={shown ? "visible" : "hidden"}>
							<SessionPane />
						</Activity>
					</div>
				</>
			);
		}

		const { baseElement } = render(<Harness />);
		const toggle = page.getByRole("button", {
			name: "Toggle activity",
		});

		await vi.waitFor(() => {
			const scroller = baseElement.querySelector<HTMLElement>("[data-scroller]");
			expect(scroller?.clientHeight).toBe(120);
		});

		const scroller = baseElement.querySelector<HTMLElement>("[data-scroller]")!;
		scroller.scrollTop = 300;
		scroller.dispatchEvent(new Event("scroll"));
		await new Promise((resolve) => requestAnimationFrame(resolve));
		expect(scroller.scrollTop).toBe(300);

		// Hide under Activity (keeps the host connected for iframes while hiding layout).
		await toggle.click();
		await vi.waitFor(() => expect(scroller.clientHeight).toBe(0));

		// Record the very first frame after unhiding where the scroller is visible again.
		const visibleScrollTops: number[] = [];
		let sampling = true;
		const sample = () => {
			if (!sampling) return;
			const current = baseElement.querySelector<HTMLElement>("[data-scroller]");
			if (current && current.clientHeight > 0) {
				visibleScrollTops.push(current.scrollTop);
			}
			requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);

		await toggle.click();
		await vi.waitFor(() => expect(visibleScrollTops.length).toBeGreaterThanOrEqual(2));
		sampling = false;

		expect(visibleScrollTops[0]).toBe(300);
	});
});
