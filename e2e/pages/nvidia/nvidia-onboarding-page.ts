import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	getLocatorByRole,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

/** kilo.nvidia's step of first-run onboarding: installing the best coding model for the GPU. */
export class NvidiaOnboardingPage {
	private readonly heading = () =>
		getLocatorByRole("heading", { name: "Run a coding model on your GPU" });
	private readonly skipButton = () => getLocatorByTestId("onboarding-skip");
	private readonly continueButton = () => getLocatorByTestId("onboarding-continue");
	/** Skip while loading, offered, or errored; Continue if nothing fits this runner's memory. */
	private readonly advanceButton = () => this.skipButton().or(this.continueButton());

	/** Moves past the step without relying on the internet catalog or runner GPU size. */
	async skipRecommendedModel(): Promise<void> {
		await expectElementToBeVisible(
			this.heading(),
			"Onboarding should offer a local model on an NVIDIA machine",
		);
		await click(this.advanceButton());
		await expectElementToBeHidden(this.heading(), {
			message: "Moving past the NVIDIA step should advance onboarding",
		});
	}
}
