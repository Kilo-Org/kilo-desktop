import { cleanup, render } from "@testing-library/react";
import { GitBranchIcon } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { CopyLabel } from "./copy-label.js";
import { TooltipProvider } from "./tooltip.js";

afterEach(cleanup);

function renderCopyLabel(props: Partial<Parameters<typeof CopyLabel>[0]> = {}) {
	const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
	const { baseElement } = render(
		<TooltipProvider>
			<CopyLabel
				value="kilo/fix"
				icon={GitBranchIcon}
				label="Branch kilo/fix"
				writeText={writeText}
				data-qa-id="branch"
				{...props}
			/>
		</TooltipProvider>,
	);
	return { writeText, label: page.elementLocator(baseElement).getByTestId("branch") };
}

describe("CopyLabel", () => {
	it("copies its value when the icon or the text is clicked", async () => {
		const { writeText, label } = renderCopyLabel();
		await expect.element(label).toHaveAccessibleName("Branch kilo/fix");

		await page.elementLocator(label.element().querySelector("svg")!).click();
		await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("kilo/fix"));
		// The copied text stays in the name: it is also the label's visible text.
		await expect.element(label).toHaveAccessibleName("Copied kilo/fix");

		await label.getByText("kilo/fix").click();
		await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
	});

	it("reports a failed write and never confirms it", async () => {
		const failure = new Error("clipboard denied");
		const onError = vi.fn();
		const { label } = renderCopyLabel({ writeText: () => Promise.reject(failure), onError });

		await label.click();

		await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
		await expect.element(label).toHaveAccessibleName("Branch kilo/fix");
	});
});
