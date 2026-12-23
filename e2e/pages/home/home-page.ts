import { click, expectElementToBeVisible, getLocatorByTestId } from "@anaconda/playwright-utils";

export class HomePage {
	async open(): Promise<void> {
		await click(getLocatorByTestId("session-list-home"));
		await expectElementToBeVisible(
			getLocatorByTestId("home-view"),
			"Home should open in the main area",
		);
	}

	async verifyFirstRun(): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByTestId("home-consent"),
			"Home should explain access before connection",
		);
		await expectElementToBeVisible(
			getLocatorByTestId("home-connect-slack"),
			"Slack should be available independently",
		);
		await expectElementToBeVisible(
			getLocatorByTestId("home-connect-jira"),
			"Jira should be available independently",
		);
	}
}
