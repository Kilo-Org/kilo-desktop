import { useEffect } from "react";

import {
	useContextKey,
	useDomainObject,
	useDomainObjectState,
	useKernel,
} from "@kilo-desktop/kernel/web";
import { toast } from "@kilo-desktop/ui/components/sonner";

import { SurveyPrompt } from "../../contracts";
import { SurveyCard } from "./SurveyCard";

const TOAST_ID = "kilo.shell/survey-prompt";

const selectVisible = (state: { visible: boolean }) => state.visible;

/**
 * Puts the survey invitation in the window's toast stack while main says it
 * shows (desktop only). It stays until answered: no timeout, no swipe away.
 */
export function SurveyPromptHost() {
	const kernel = useKernel();
	const desktop = useContextKey("kernel/desktop");
	const prompt = useDomainObject(SurveyPrompt);
	const visible = useDomainObjectState(SurveyPrompt, selectVisible) ?? false;

	useEffect(() => {
		if (!desktop || !visible || !prompt) return;
		const answer = (method: "accept" | "decline") => {
			toast.dismiss(TOAST_ID);
			void prompt.methods[method](undefined).catch((error: unknown) =>
				kernel.kernelSdk.logger.warn(`Could not ${method} the survey invitation`, error),
			);
		};
		toast.custom(
			() => <SurveyCard onAccept={() => answer("accept")} onDecline={() => answer("decline")} />,
			{ id: TOAST_ID, duration: Number.POSITIVE_INFINITY, dismissible: false, unstyled: true },
		);
		return () => {
			toast.dismiss(TOAST_ID);
		};
	}, [desktop, visible, prompt, kernel]);

	return null;
}
