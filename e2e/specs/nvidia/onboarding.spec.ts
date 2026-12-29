import { onboardingTest as test } from "../../fixtures/nvidia.js";

test.describe("NVIDIA onboarding step", () => {
	test("offers a local model on an NVIDIA machine and can be skipped", async ({
		appShellPage,
		onboardingPage,
		nvidiaOnboardingPage,
	}) => {
		await onboardingPage.verifyWelcomeShown();
		await onboardingPage.acceptTerms();
		await onboardingPage.verifySignedInAsE2eIdentity();
		await onboardingPage.continueToNextStep();
		await onboardingPage.chooseWorkStyle();
		await nvidiaOnboardingPage.skipRecommendedModel();
		await onboardingPage.skipWorkspace();
		await onboardingPage.verifyClosed();
		await appShellPage.verifyShellIsLoaded();
	});
});
