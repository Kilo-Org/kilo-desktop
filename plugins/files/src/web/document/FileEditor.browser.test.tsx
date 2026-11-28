import { getHighlighterType } from "@pierre/diffs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";

import { FileEditor } from "./FileEditor.js";

afterEach(cleanup);

const CODE = "export function add(a: number, b: number): number {\n\treturn a + b;\n}\n";

function editorTokenColors(): Set<string> {
	const spans = [...document.querySelectorAll("diffs-container")].flatMap((host) => [
		...(host.shadowRoot?.querySelectorAll<HTMLElement>("[data-line] span[style]") ?? []),
	]);
	return new Set(spans.map((span) => span.getAttribute("style") ?? ""));
}

function markdownTokenColors(): Set<string> {
	const spans = document.querySelectorAll<HTMLElement>('[data-markdown="code-block"] code span');
	return new Set([...spans].map((span) => span.style.color).filter(Boolean));
}

describe("FileEditor", () => {
	it("highlights on the same @pierre/highlights engine as markdown, side by side", async () => {
		render(
			<>
				<FileEditor
					relativePath="src/add.ts"
					contents={CODE}
					revealLine={undefined}
					editable={false}
					theme="light"
					shiki="pierre-light"
					reloadVersion={0}
					documentRevision={null}
					editorOptions={{}}
				/>
				<MarkdownContent codeTheme="pierre-light" text={`\`\`\`ts\n${CODE}\`\`\`\n`} />
			</>,
		);

		await expect.poll(() => editorTokenColors().size, { timeout: 10_000 }).toBeGreaterThan(1);
		await expect.poll(() => markdownTokenColors().size, { timeout: 10_000 }).toBeGreaterThan(1);
		expect(getHighlighterType()).toBe("highlights");
	});
});
