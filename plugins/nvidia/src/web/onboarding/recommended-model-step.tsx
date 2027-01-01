import type {
	OnboardingStepImplementation,
	OnboardingStepProps,
} from "@kilo-desktop/plugin-shell/contracts";

import { LocalServerShowcase } from "./LocalServerShowcase";
import {
	NoRecommendedModel,
	RecommendedModelCard,
	RecommendedModelError,
	RecommendedModelSkeleton,
} from "./RecommendedModel";
import { useModelInstall, useRecommendedCodingModel } from "./use-model-install";

/**
 * Offers the NVIDIA catalog's best coding model for this machine. Offered only
 * on a machine that can run NVIDIA's recipes (`showWhen`). Installing never
 * holds up the tour: Skip shows until the download starts, then Continue.
 */
export const recommendedModelStep: OnboardingStepImplementation = {
	Step: RecommendedModelOnboardingStep,
};

function RecommendedModelOnboardingStep({ next, children }: OnboardingStepProps) {
	const recommendation = useRecommendedCodingModel();
	const recommended = recommendation.data ?? null;
	const install = useModelInstall(recommended);
	const nothingFits = recommendation.data === null;
	const canContinue =
		nothingFits || install.state.status === "downloading" || install.state.status === "installed";

	return children({
		title: "Run a coding model on your GPU",
		subtitle:
			"Your NVIDIA GPU can run coding models locally. Install the best match for your hardware from NVIDIA’s catalog.",
		body: recommended ? (
			<RecommendedModelCard recommended={recommended} install={install} />
		) : nothingFits ? (
			<NoRecommendedModel />
		) : recommendation.isError ? (
			<RecommendedModelError
				message={recommendation.error.message}
				retrying={recommendation.isFetching}
				onRetry={() => void recommendation.refetch()}
			/>
		) : (
			<RecommendedModelSkeleton />
		),
		aside: <LocalServerShowcase model={recommended?.model ?? null} />,
		primary: canContinue ? { label: "Continue", onClick: next } : null,
		skippable: !canContinue,
	});
}
