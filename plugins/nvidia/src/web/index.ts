import { definePlugin } from "@kilo-desktop/kernel";
import { OnboardingStep } from "@kilo-desktop/plugin-shell/contracts";

import { NVIDIA_ONBOARDING_STEP } from "../contracts";
import { recommendedModelStep } from "./onboarding/recommended-model-step";

/** kilo.nvidia's renderer entry: the onboarding step that installs a recommended model. */
export const nvidiaWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(OnboardingStep, NVIDIA_ONBOARDING_STEP, recommendedModelStep);
	},
});
