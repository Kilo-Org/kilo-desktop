import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { ReadFile } from "../documents.js";
import { MarkdownPreview } from "./MarkdownPreview.js";

const read: ReadFile = async () => ({
	kind: "text",
	contents: "",
	byteLength: 0,
	truncated: false,
	revision: "a".repeat(64),
});

afterEach(cleanup);

describe("MarkdownPreview", () => {
	it("keeps a rendered Mermaid diagram mounted across parent re-renders", async () => {
		const onOpenFile = vi.fn();
		const preview = () => (
			<MarkdownPreview
				contents={"# Diagram\n\n```mermaid\nflowchart LR\n  Start --> Done\n```"}
				onOpenFile={onOpenFile}
				read={read}
				relativePath="docs/readme.md"
				workspaceDirectory="/workspace/project"
			/>
		);
		const { rerender } = render(preview());
		await expect.element(page.getByRole("img", { name: "Mermaid diagram" })).toBeVisible();
		const svg = document.querySelector('[data-qa-id="mermaid-diagram"] svg');
		expect(svg).not.toBeNull();

		rerender(preview());
		rerender(preview());

		expect(document.querySelector('[data-qa-id="mermaid-diagram"] svg')).toBe(svg);
		expect(document.querySelector('[data-qa-id="mermaid-diagram"]')?.textContent).not.toContain(
			"Rendering diagram",
		);
	});

	it("offers right-click actions to reveal and copy path on relative file links", async () => {
		const onRevealInFileManager = vi.fn();
		const onCopyPath = vi.fn();
		render(
			<MarkdownPreview
				contents="Read [the guide](./guide.md)."
				onCopyPath={onCopyPath}
				onOpenFile={vi.fn()}
				onRevealInFileManager={onRevealInFileManager}
				read={read}
				relativePath="docs/readme.md"
				workspaceDirectory="/workspace/project"
			/>,
		);

		await page.getByTestId("markdown-file-link").click({ button: "right" });
		await page.getByTestId("markdown-file-link-reveal").click();
		expect(onRevealInFileManager).toHaveBeenCalledWith("docs/guide.md");

		await page.getByTestId("markdown-file-link").click({ button: "right" });
		await page.getByTestId("markdown-file-link-copy-path").click();
		expect(onCopyPath).toHaveBeenCalledWith("docs/guide.md");
	});
});
