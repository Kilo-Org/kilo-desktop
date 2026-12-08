import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MarkdownContent } from "./markdown-content.js";

afterEach(cleanup);

/**
 * Clicks the only link and reports whether the browser would follow it. A
 * window listener runs after React's handlers, records the outcome, and then
 * cancels the click so the test page never navigates.
 */
function clickLink(container: HTMLElement): boolean {
	const link = container.querySelector("a");
	if (!link) throw new Error("Expected a link");
	let followed = false;
	const record = (event: Event) => {
		followed = !event.defaultPrevented;
		event.preventDefault();
	};
	window.addEventListener("click", record);
	link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
	window.removeEventListener("click", record);
	return followed;
}

describe("MarkdownContent links", () => {
	it.each(["/Users/me/notes.md", "docs/notes.md"])(
		"does not follow %s away from the app document",
		(href) => {
			const { container } = render(<MarkdownContent text={`[notes](${href})`} />);

			expect(clickLink(container)).toBe(false);
		},
	);

	it.each(["https://example.com/docs", "#details"])("follows %s", (href) => {
		const { container } = render(<MarkdownContent text={`[link](${href})`} />);

		expect(clickLink(container)).toBe(true);
	});
});
