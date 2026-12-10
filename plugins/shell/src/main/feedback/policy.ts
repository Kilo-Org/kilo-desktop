import type { SurveyCampaign } from "./campaign";

/** What the survey prompt keeps on this device. */
export interface SurveyRecord extends Record<string, unknown> {
	/** Days the app was launched on, counted once per local calendar day. */
	readonly launchDays: number;
	/** The last counted day, `YYYY-MM-DD`. */
	readonly lastLaunchDay: string | null;
	/** Campaigns the person said yes or no to. */
	readonly answered: readonly string[];
}

export const EMPTY_SURVEY_RECORD: SurveyRecord = {
	launchDays: 0,
	lastLaunchDay: null,
	answered: [],
};

/** The prompt is due from this launch day on. */
const SURVEY_MIN_LAUNCH_DAYS = 3;

/** Counts a launch once per day, so restarts after an update or a crash don't add up. */
export function recordLaunch(record: SurveyRecord, today: string): SurveyRecord {
	if (record.lastLaunchDay === today) return record;
	return { ...record, launchDays: record.launchDays + 1, lastLaunchDay: today };
}

export function recordAnswer(record: SurveyRecord, campaignId: string): SurveyRecord {
	if (record.answered.includes(campaignId)) return record;
	return { ...record, answered: [...record.answered, campaignId] };
}

export function isSurveyDue({
	record,
	campaign,
	enabled,
	onboarded,
}: {
	readonly record: SurveyRecord;
	readonly campaign: SurveyCampaign;
	/** The `survey-prompt` flag. */
	readonly enabled: boolean;
	/** Onboarding was finished or skipped. */
	readonly onboarded: boolean;
}): boolean {
	return (
		enabled &&
		onboarded &&
		surveyLink(campaign) !== null &&
		record.launchDays >= SURVEY_MIN_LAUNCH_DAYS &&
		!record.answered.includes(campaign.id)
	);
}

/** The link "Let's go" opens, or null when the campaign has no usable `https` link. */
export function surveyLink(campaign: SurveyCampaign): string | null {
	if (!URL.canParse(campaign.url)) return null;
	const url = new URL(campaign.url);
	if (url.protocol !== "https:") return null;
	url.searchParams.set("campaign", campaign.id);
	return url.href;
}

/** The local calendar day, `YYYY-MM-DD`. */
export function localDay(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
