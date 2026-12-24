import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { TooltipProvider } from "./tooltip.js";
import { WizardStepIndicator } from "./wizard-step-indicator.js";

afterEach(() => cleanup());

const STEPS = [
	{ id: "start", label: "How to start" },
	{ id: "review", label: "Review" },
] as const;

describe("WizardStepIndicator", () => {
	it("shows the current step at full strength even when it can't be clicked", async () => {
		render(
			<TooltipProvider>
				<WizardStepIndicator
					steps={STEPS}
					currentStep="review"
					qaPrefix="test"
					canSelect={(id) => id === "start"}
					onSelect={() => {}}
				/>
			</TooltipProvider>,
		);

		const current = page.getByRole("button", { name: "Go to step 2: Review" });
		await expect.element(current).toHaveAttribute("aria-current", "step");
		expect(getComputedStyle(current.element()).opacity).toBe("1");
		await expect.element(page.getByText("2 of 2")).toBeVisible();
	});
});
