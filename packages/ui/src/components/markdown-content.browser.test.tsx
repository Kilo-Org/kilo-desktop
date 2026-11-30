import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { preloadMarkdownHighlighter } from "../hooks/use-markdown-highlighter.js";
import { preloadMarkdownMermaid } from "../hooks/use-markdown-mermaid.js";
import type { MarkdownRendererExtension } from "../lib/markdown-extension.js";
import { INLINE_DATA_IMAGES } from "../lib/markdown-inline-images.js";
import { markdownIslandHtml } from "../lib/markdown-islands.js";
import { MarkdownContent } from "./markdown-content.js";

afterEach(cleanup);

describe("MarkdownContent", () => {
	it("renders GitHub Flavored Markdown and drops raw HTML", async () => {
		render(
			<MarkdownContent
				text={"# Title\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n\n<b>raw</b> ~~gone~~"}
			/>,
		);

		await expect.element(page.getByRole("heading", { name: "Title" })).toBeVisible();
		expect(document.querySelectorAll("td")).toHaveLength(2);
		expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
		expect(document.querySelector("b")).toBeNull();
		expect(document.querySelector("del")?.textContent).toBe("gone");
	});

	it("renders TeX math as SVG and leaves prices as text", async () => {
		render(<MarkdownContent text={"Euler: $e^{i\\pi}+1=0$ costs $5.\n\n$$\n\\frac{a}{b}\n$$\n"} />);

		await expect.element(page.getByRole("img", { name: "e^{i\\pi}+1=0" })).toBeVisible();
		expect(document.querySelector('svg[data-markdown="math-display"]')).not.toBeNull();
		expect(document.querySelector("p")?.textContent).toContain("costs $5.");
	});

	it("renders mermaid fences as diagrams and leaves other code alone", async () => {
		render(
			<MarkdownContent
				text={"```mermaid\nflowchart LR\n  A --> B\n```\n\n```js\nconst a = 1;\n```\n\nUse `x`."}
			/>,
		);

		await expect
			.poll(() => document.querySelector('[data-markdown="mermaid"] svg'), { timeout: 10_000 })
			.not.toBeNull();
		expect(document.querySelectorAll("pre")).toHaveLength(1);
		expect(document.querySelector('[data-mermaid-action="expand"]')).toBeNull();
		expect(document.querySelector("pre code.language-js")?.textContent).toBe("const a = 1;\n");
		expect(document.querySelector("p code")?.textContent).toBe("x");
	});

	it("opens a drawn diagram through onExpandMermaid, from Expand or the diagram", async () => {
		const onExpandMermaid = vi.fn();
		render(
			<MarkdownContent
				onCopyCode={vi.fn()}
				onExpandMermaid={onExpandMermaid}
				text={"```mermaid\nflowchart LR\n  A --> B\n```\n"}
			/>,
		);

		const expand = page.getByRole("button", { name: "Open diagram in viewer" });
		await expect.element(expand).toBeVisible();
		// Shown in the code header, just before Copy.
		const expandBox = expand.element().getBoundingClientRect();
		const copyBox = page
			.getByRole("button", { name: "Copy code" })
			.element()
			.getBoundingClientRect();
		expect(expandBox.top).toBeCloseTo(copyBox.top, 0);
		expect(expandBox.right).toBeLessThanOrEqual(copyBox.left);
		expect(copyBox.left - expandBox.right).toBeLessThan(8);
		await expand.click();
		expect(onExpandMermaid).toHaveBeenLastCalledWith({
			code: "flowchart LR\n  A --> B\n",
			element: document.querySelector('[data-markdown="mermaid"]'),
		});
		document
			.querySelector<SVGElement>('[data-markdown="mermaid"] svg')
			?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(onExpandMermaid).toHaveBeenCalledTimes(2);
	});

	it("keeps a mermaid fence that does not parse as code", async () => {
		render(<MarkdownContent text={"```mermaid\nnotADiagram\n  nonsense\n```\n"} />);

		await expect
			.poll(() => document.querySelector("pre code")?.textContent, { timeout: 10_000 })
			.toContain("nonsense");
		expect(document.querySelector('[data-markdown="mermaid"]')).toBeNull();
	});

	it("applies extension hooks, renderers, islands and clicks", async () => {
		const clicked = vi.fn();
		const extension: MarkdownRendererExtension = {
			components: {
				a: (html) => html.replace("<a ", '<a data-extended="" '),
			},
			renderers: [
				{
					language: "note",
					render: ({ code }) => markdownIslandHtml("div", "note", { text: code.trim() }),
				},
			],
			islands: {
				note: { render: (data) => <strong data-qa-id="note">{String(data.text)}</strong> },
			},
			onClick: (event) => {
				const anchor = (event.target as Element).closest("a");
				if (!anchor) return;
				event.preventDefault();
				clicked(anchor.getAttribute("href"));
			},
		};
		render(
			<MarkdownContent
				extensions={[extension]}
				text={"[Docs](https://example.com/?a=1&b=2)\n\n```note\nHello\n```\n"}
			/>,
		);

		await expect.element(page.getByTestId("note")).toHaveTextContent("Hello");
		await page.getByRole("link", { name: "Docs" }).click();
		expect(document.querySelector("a[data-extended]")).not.toBeNull();
		expect(clicked).toHaveBeenCalledWith("https://example.com/?a=1&b=2");
	});

	it("keeps relative links from navigating the window", async () => {
		render(<MarkdownContent text={"[Elsewhere](docs/other.md)"} />);
		const onWindowClick = vi.fn((event: MouseEvent) => event.defaultPrevented);
		window.addEventListener("click", onWindowClick);
		try {
			await page.getByRole("link", { name: "Elsewhere" }).click();
			expect(onWindowClick).toHaveReturnedWith(true);
		} finally {
			window.removeEventListener("click", onWindowClick);
		}
	});

	it("copies code blocks through onCopyCode", async () => {
		const onCopyCode = vi.fn();
		render(<MarkdownContent onCopyCode={onCopyCode} text={"```sh\npnpm test\n```\n"} />);

		await page.getByRole("button", { name: "Copy code" }).click();

		expect(onCopyCode).toHaveBeenCalledWith("pnpm test\n");
		await expect
			.element(page.getByRole("button", { name: "Copy code" }))
			.toHaveAttribute("data-copied", "true");
	});

	it("keeps inline data: images with INLINE_DATA_IMAGES, and drops them without it", async () => {
		const pixel = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
		const text = `![dot](${pixel}) [bad](data:text/html,hi) ![remote](https://example.com/a.png)`;
		const { unmount } = render(<MarkdownContent text={text} />);
		await expect.element(page.getByRole("img", { name: "remote" })).toBeInTheDocument();
		expect(document.querySelector('img[alt="dot"]')).toBeNull();
		unmount();

		render(<MarkdownContent text={text} extensions={[INLINE_DATA_IMAGES]} />);

		await expect.element(page.getByRole("img", { name: "dot" })).toHaveAttribute("src", pixel);
		expect(document.querySelector('a[href^="data:"]')).toBeNull();
		expect(document.querySelector('img[alt="remote"]')?.getAttribute("src")).toBe(
			"https://example.com/a.png",
		);
	});

	it("leaves code over 50,000 characters unhighlighted", async () => {
		const long = `const a = 1;\n${"// x\n".repeat(10_001)}`;
		render(
			<MarkdownContent
				codeTheme="pierre-light"
				text={"```js\nconst a = 1;\n```\n\n```js\n" + long + "```\n"}
			/>,
		);

		await expect
			.poll(() => document.querySelectorAll("pre code")[0]?.querySelector("span[style]"))
			.not.toBeNull();
		expect(document.querySelectorAll("pre code")[1]?.querySelector("span[style]")).toBeNull();
	});

	it("highlights code on the first commit once preloadMarkdownHighlighter resolves", async () => {
		await preloadMarkdownHighlighter("github-dark");

		render(<MarkdownContent codeTheme="github-dark" text={"```ts\nconst answer = 42;\n```\n"} />);

		expect(document.querySelector("pre code span[style]")).not.toBeNull();
	});

	it("renders mermaid diagrams on the first commit once preloadMarkdownMermaid resolves", async () => {
		await preloadMarkdownMermaid(false);

		render(<MarkdownContent text={"```mermaid\ngraph LR\n  A --> B\n```\n"} />);

		expect(document.querySelector('[data-markdown="mermaid"] svg')).not.toBeNull();
	});
});
