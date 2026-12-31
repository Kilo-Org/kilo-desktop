import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToHaveText,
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
		await fill(getLocatorByTestId("activity-task-input"), title);
		await click(getLocatorByTestId("activity-task-add"));
		await this.verifyTaskShown(title);
	}

	async completeTask(title: string): Promise<void> {
		await click(this.task(title).locator('[data-qa-id^="activity-done-"]'));
	}

	async openTab(tab: "active" | "snoozed" | "done"): Promise<void> {
		await click(getLocatorByTestId(`activity-tab-${tab}`));
	}

	async verifyTaskShown(title: string): Promise<void> {
		await expectElementToBeVisible(this.task(title), `"${title}" should be listed`);
	}

	async startTask(title: string, context: string): Promise<void> {
		const task = this.task(title);
		await click(task.locator('[data-qa-id^="activity-item-"]'));
		await fill(task.locator('[data-qa-id^="activity-context-"]'), context);
		await click(task.locator('[data-qa-id^="activity-start-"]'));
	}

	/** Activity is still open, and the task has moved from To-do to In progress. */
	async verifyTaskStarted(title: string): Promise<void> {
		await expectElementToBeVisible(
			this.section("in-progress").filter({ hasText: title }),
			`"${title}" should be in progress`,
		);
		await expectElementToBeHidden(
			this.section("todo").filter({ hasText: title }),
			`"${title}" should have left To-do`,
		);
		await expectElementToBeVisible(
			getLocatorByTestId("activity-view"),
			"Starting a task should not leave Activity",
		);
	}

	async verifyTaskStatus(title: string, status: string): Promise<void> {
		await expectElementToHaveText(
			this.task(title).locator('[data-qa-id="session-status"]'),
			status,
			`"${title}" should be "${status}"`,
		);
	}

	private section(section: "todo" | "in-progress") {
		return getLocator(`[data-qa-id="activity-section-${section}"] ol > li`);
	}

	private task(title: string) {
		return getLocator('[data-qa-id="activity-view"] ol > li').filter({ hasText: title });
	}
}
