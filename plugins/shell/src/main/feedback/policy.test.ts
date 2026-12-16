import { describe, expect, it } from "vitest";

import {
	EMPTY_SURVEY_RECORD,
	isSurveyDue,
	localDay,
	recordLaunch,
	recordAnswer,
	type SurveyRecord,
} from "./policy";

const campaign = { id: "2026-12", url: "https://survey.test/desktop" };

function due(record: SurveyRecord, overrides: Partial<Parameters<typeof isSurveyDue>[0]> = {}) {
	return isSurveyDue({ record, campaign, enabled: true, onboarded: true, ...overrides });
}

describe("recordLaunch", () => {
	it("counts the first launch of a day", () => {
		expect(recordLaunch(EMPTY_SURVEY_RECORD, "2026-12-01")).toEqual({
			launchDays: 1,
			lastLaunchDay: "2026-12-01",
			answered: [],
		});
	});

	it("counts relaunches on the same day once, so update restarts don't add up", () => {
		const first = recordLaunch(EMPTY_SURVEY_RECORD, "2026-12-01");

		expect(recordLaunch(first, "2026-12-01")).toBe(first);
	});

	it("counts each new day", () => {
		const days = ["2026-12-01", "2026-12-03", "2026-12-09"].reduce(
			recordLaunch,
			EMPTY_SURVEY_RECORD,
		);

		expect(days.launchDays).toBe(3);
		expect(days.lastLaunchDay).toBe("2026-12-09");
	});
});

describe("isSurveyDue", () => {
	const thirdDay: SurveyRecord = { launchDays: 3, lastLaunchDay: "2026-12-09", answered: [] };

	it("is due from the third launch day", () => {
		expect(due({ ...thirdDay, launchDays: 2 })).toBe(false);
		expect(due(thirdDay)).toBe(true);
		expect(due({ ...thirdDay, launchDays: 9 })).toBe(true);
	});

	it("waits for the flag", () => {
		expect(due(thirdDay, { enabled: false })).toBe(false);
	});

	it("waits for onboarding to be finished or skipped", () => {
		expect(due(thirdDay, { onboarded: false })).toBe(false);
	});

	it.each(["", "research.example/survey", "http://survey.test/desktop"])(
		"is never due without a usable https survey link (%j)",
		(url) => {
			expect(due(thirdDay, { campaign: { ...campaign, url } })).toBe(false);
		},
	);

	it("is not due again once this campaign was answered, but a new campaign is", () => {
		const answered = recordAnswer(thirdDay, campaign.id);

		expect(due(answered)).toBe(false);
		expect(due(answered, { campaign: { id: "2027-06", url: campaign.url } })).toBe(true);
	});
});

describe("recordAnswer", () => {
	it("records a campaign once", () => {
		const once = recordAnswer(EMPTY_SURVEY_RECORD, "2026-12");

		expect(once.answered).toEqual(["2026-12"]);
		expect(recordAnswer(once, "2026-12")).toBe(once);
	});
});

describe("localDay", () => {
	it("is the local calendar day", () => {
		expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
	});
});
