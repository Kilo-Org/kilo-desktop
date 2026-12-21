import { useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { KILO_TERMS_VERSION, KiloTerms } from "@kilo-desktop/plugin-core/contracts";

import type { OnboardingStepImplementation, OnboardingStepProps } from "../../../contracts";
import { resolveOrganizationAccess } from "../kilo-account";
import { useKiloAccount } from "../use-kilo-account";
import { SignInShowcase, SignInStep } from "./SignInStep";
import { WelcomeStep } from "./WelcomeStep";

/**
 * The welcome splash, and the terms gate: required while the current terms
 * aren't accepted, so it covers the app until they are.
 */
export const welcomeStep: OnboardingStepImplementation = { Step: WelcomeOnboardingStep };

function WelcomeOnboardingStep({ next, children }: OnboardingStepProps) {
	const terms = useDomainObject(KiloTerms);
	const [checked, setChecked] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const accept = async () => {
		if (!terms) return;
		setBusy(true);
		setError(null);
		try {
			await terms.methods.accept({ version: KILO_TERMS_VERSION });
			next();
		} catch {
			setError("Could not save your acceptance. Try again.");
		}
		setBusy(false);
	};

	return children({
		primary: null,
		busy,
		body: (
			<WelcomeStep
				termsAccepted={checked}
				busy={busy}
				error={error}
				onTermsAcceptedChange={setChecked}
				onContinue={() => void accept()}
			/>
		),
	});
}

export const signInStep: OnboardingStepImplementation = { Step: SignInOnboardingStep };

function SignInOnboardingStep({ next, children }: OnboardingStepProps) {
	const auth = useKiloAccount();
	const signedIn = auth.signedIn === true && !auth.signOutError;
	const orgAccess = resolveOrganizationAccess(auth.profile);
	const orgBusy = auth.organizationSwitch.status !== "idle";
	const ready = signedIn && orgAccess.status === "ready" && !orgBusy;
	const awaitingOrg = signedIn && !ready;
	return children({
		title: ready
			? "Signed in to Kilo"
			: awaitingOrg
				? "Authorize your organization"
				: "Sign in to Kilo",
		subtitle: ready
			? "Frontier models, credits, and your team's settings are ready to use."
			: awaitingOrg
				? "Complete organization authorization to unlock Kilo Gateway models."
				: "One account for frontier models, credits, and your team's settings. You can skip this and connect later from Settings → AI Providers.",
		body: <SignInStep auth={auth} onCopy={auth.copyText} />,
		aside: <SignInShowcase />,
		// One way forward: Continue once signed in and authorized, otherwise Skip.
		primary: ready ? { label: "Continue", onClick: next } : null,
		skippable: !ready,
	});
}
