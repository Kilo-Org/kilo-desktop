import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { MermaidDiagram } from "./mermaid-diagram.js";
import { sanitizeMermaidSvg } from "./mermaid-renderer.js";

afterEach(cleanup);

describe("MermaidDiagram", () => {
	it("reports its state and hands over the rendered SVG", async () => {
		const onStateChange = vi.fn();
		const onReady = vi.fn();
		render(
			<MermaidDiagram
				code={"flowchart LR\n  Start --> Done"}
				onStateChange={onStateChange}
				onReady={onReady}
			/>,
		);

		await expect
			.poll(() => onStateChange.mock.calls.map(([state]) => state), { timeout: 15_000 })
			.toEqual(["loading", "ready"]);
		expect(onReady).toHaveBeenCalledWith(document.querySelector("svg.pele"));
	});

	it("shows the error and source for a diagram it can't render", async () => {
		const onStateChange = vi.fn();
		render(<MermaidDiagram code={"notADiagram\n  nonsense"} onStateChange={onStateChange} />);

		await expect.element(page.getByText("Could not render this Mermaid diagram")).toBeVisible();
		await expect.element(page.getByText("nonsense", { exact: false })).toBeVisible();
		await expect.poll(() => onStateChange.mock.lastCall?.[0]).toBe("error");
	});
});
describe("sanitizeMermaidSvg", () => {
	it("strips external paint references and unsafe styles while keeping local references", () => {
		const fragment = sanitizeMermaidSvg(
			`<svg xmlns="http://www.w3.org/2000/svg">` +
				`<rect id="a" fill="url(https://evil.example/a)" stroke="url(#local-grad)" ` +
				`style="position: fixed; fill: red; background-image: url(https://evil.example/b)" />` +
				`<a href="https://evil.example"><text>link</text></a>` +
				`<foreignObject><div>html</div></foreignObject>` +
				`</svg>`,
		);

		const rect = fragment.querySelector("rect");
		expect(rect).not.toBeNull();
		expect(rect?.getAttribute("fill")).toBeNull();
		expect(rect?.getAttribute("stroke")).toBe("url(#local-grad)");
		expect(rect?.getAttribute("style")).toContain("fill: red");
		expect(rect?.getAttribute("style")).not.toContain("position");
		expect(rect?.getAttribute("style")).not.toContain("evil.example");
		expect(fragment.querySelector("a")).toBeNull();
		expect(fragment.querySelector("foreignObject")).toBeNull();
	});
});
