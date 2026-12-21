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
	const profileMissing = signedIn && auth.profile === null;
	const orgAccess = resolveOrganizationAccess(auth.profile);
	const orgBusy = auth.organizationSwitch.status !== "idle";
	const ready = signedIn && !profileMissing && orgAccess.status === "ready" && !orgBusy;
	const orgBlocked = signedIn && !profileMissing && !orgBusy && orgAccess.status === "blocked";
	const orgContextError =
		signedIn && !profileMissing && !orgBusy && orgAccess.status === "context_unavailable";
	const orgSwitchError =
		signedIn && !profileMissing && auth.organizationSwitch.status === "error";
	const awaitingOrg =
		signedIn &&
		!profileMissing &&
		!ready &&
		!orgBlocked &&
		!orgContextError &&
		!orgSwitchError;
	const title = ready
		? "Signed in to Kilo"
		: profileMissing
			? auth.profileError
				? "Could not load your Kilo account"
				: "Finishing Kilo sign-in"
			: orgBlocked
				? "Organization access blocked"
				: orgContextError
					? "Could not verify organization access"
					: orgSwitchError
						? "Could not authorize your organization"
						: awaitingOrg
							? "Authorize your organization"
							: "Sign in to Kilo";
	const subtitle = ready
		? "Frontier models, credits, and your team's settings are ready to use."
		: profileMissing
			? auth.profileError
				? "Retry loading your account details before continuing."
				: "Loading your Kilo account details…"
			: orgBlocked
				? "Your account cannot use Kilo Gateway under its current organization policy."
				: orgContextError
					? "Retry verifying your organization access before continuing."
					: orgSwitchError
						? "Retry organization authorization or skip and connect later from Settings."
						: awaitingOrg
							? "Complete organization authorization to unlock Kilo Gateway models."
							: "One account for frontier models, credits, and your team's settings. You can skip this and connect later from Settings → AI Providers.";
	return children({
		title,
		subtitle,
		body: <SignInStep auth={auth} onCopy={auth.copyText} />,
		aside: <SignInShowcase />,
		// One way forward: Continue once signed in and authorized, otherwise Skip.
		primary: ready ? { label: "Continue", onClick: next } : null,
		skippable: !ready,
	});
}
