import { LocalModelServerPage } from "../pages/local-inference/local-model-server-page.js";
import { NvidiaCatalogPage } from "../pages/nvidia/nvidia-catalog-page.js";
import { NvidiaOnboardingPage } from "../pages/nvidia/nvidia-onboarding-page.js";
import { OnboardingPage } from "../pages/shell/onboarding-page.js";
import { SHOW_ONBOARDING_LAUNCH_ENV } from "../testdata/onboarding.js";
import { test as shellTest } from "./shell.js";

/** Pretends to be a machine with an NVIDIA GPU, so the specs run on any. */
const NVIDIA_MACHINE_ENV = { KILO_NVIDIA_MODELS_HARDWARE: "geforce-rtx:32" };

export const test = shellTest.extend<{
	localModelServerPage: LocalModelServerPage;
	nvidiaCatalogPage: NvidiaCatalogPage;
}>({
	appIsolationKey: "nvidia-catalog",
	appLaunchEnv: NVIDIA_MACHINE_ENV,
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	localModelServerPage: async ({}, use) => {
		await use(new LocalModelServerPage());
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	nvidiaCatalogPage: async ({}, use) => {
		await use(new NvidiaCatalogPage());
	},
});

/** First-run onboarding on an NVIDIA machine, on a fresh profile with no accepted terms. */
export const onboardingTest = shellTest.extend<{
	onboardingPage: OnboardingPage;
	nvidiaOnboardingPage: NvidiaOnboardingPage;
}>({
	appIsolationKey: "nvidia-onboarding",
	appLaunchEnv: { ...SHOW_ONBOARDING_LAUNCH_ENV, ...NVIDIA_MACHINE_ENV },
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	onboardingPage: async ({}, use) => {
		await use(new OnboardingPage());
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	nvidiaOnboardingPage: async ({}, use) => {
		await use(new NvidiaOnboardingPage());
	},
});

export const { expect } = test;
