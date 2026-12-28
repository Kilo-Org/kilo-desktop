import { click, expectElementToBeVisible, getLocatorByTestId } from "@anaconda/playwright-utils";

export class ActivityPage {
	async open(): Promise<void> {
		await click(getLocatorByTestId("session-list-activity"));
		await expectElementToBeVisible(
			getLocatorByTestId("activity-view"),
			"Activity should open in the main area",
		);
	}

	async verifyFirstRun(): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByTestId("activity-connect-slack"),
			"Slack should be available independently",
		);
		await expectElementToBeVisible(
			getLocatorByTestId("activity-connect-jira"),
			"Jira should be available independently",
		);
		await expectElementToBeVisible(
			getLocatorByTestId("activity-connect-github"),
			"GitHub should be available independently",
		);
	}
}
