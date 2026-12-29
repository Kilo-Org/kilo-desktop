import {
	click,
	expectElementToBeVisible,
	fill,
	getLocator,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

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

	async addTask(title: string): Promise<void> {
		await click(getLocatorByTestId("activity-add-task"));
		await fill(getLocatorByTestId("activity-task-title"), title);
		await click(getLocatorByTestId("activity-task-save"));
		await this.verifyTaskShown(title);
	}

	async completeTask(title: string): Promise<void> {
		await click(this.task(title).locator('[data-qa-id^="activity-done-"]'));
	}

	async openTab(tab: "todo" | "in-progress" | "snoozed" | "done"): Promise<void> {
		await click(getLocatorByTestId(`activity-tab-${tab}`));
	}

	async verifyTaskShown(title: string): Promise<void> {
		await expectElementToBeVisible(this.task(title), `"${title}" should be listed`);
	}

	private task(title: string) {
		return getLocator('[data-qa-id="activity-view"] ol > li').filter({ hasText: title });
	}
}
