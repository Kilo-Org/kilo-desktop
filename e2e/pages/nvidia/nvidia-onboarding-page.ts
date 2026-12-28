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

	/** Skips without waiting for the catalog, which is read from the internet. */
	async skipRecommendedModel(): Promise<void> {
		await expectElementToBeVisible(
			this.heading(),
			"Onboarding should offer a local model on an NVIDIA machine",
		);
		await click(this.skipButton());
		await expectElementToBeHidden(this.heading(), {
			message: "Skipping should move past the NVIDIA step",
		});
	}
}
