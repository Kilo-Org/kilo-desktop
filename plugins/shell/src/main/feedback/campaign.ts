export interface SurveyCampaign {
	/** Changing it asks everyone again, including people who answered the previous one. */
	readonly id: string;
	/** Opened in the browser by "Let's go"; the prompt never shows while it is empty. */
	readonly url: string;
}

/**
 * The survey the prompt invites people to. Its link is baked in by official
 * builds (`VITE_SURVEY_URL`, a GitHub Actions variable) so it stays out of the
 * public repo; source builds have none and never show the prompt. The card's
 * copy lives in `web/feedback/SurveyCard.tsx`: a new survey changes it, the id
 * and the variable. The `survey-prompt` flag turns the prompt on and targets it.
 */
export const SURVEY_CAMPAIGN: SurveyCampaign = {
	id: "2026-12-desktop",
	url: import.meta.env.VITE_SURVEY_URL?.trim() ?? "",
};
