import {
	click,
	expectElementToBeEnabled,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToHaveAttribute,
	expectElementToHaveValue,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

/**
 * Settings → Sessions (kilo.work-sessions): the automatic archive rules,
 * kilo.git's pull request rules among them, and the inactivity rule's days.
 */
export class SessionSettingsPage {
	private readonly page = () => getLocatorByTestId("auto-archive-settings");
	private readonly rule = (key: string) =>
		getLocatorByTestId(`auto-archive-rule-${key.replace("/", "-")}`);
	private readonly inactive = () => this.rule("kilo.work-sessions/inactive");
	private readonly merged = () => this.rule("kilo.git/pull-request-merged");
	private readonly keepWithPullRequest = () => this.rule("kilo.git/pull-request-keep");
	private readonly days = () => getLocatorByTestId("auto-archive-inactive-days");

	async open(): Promise<void> {
		await click(getLocatorByTestId("settings-section-sessions"));
		await expectElementToBeVisible(
			this.page(),
			"Sessions settings should open from the settings navigation",
		);
		await expectElementToBeEnabled(this.inactive(), "Sessions settings should finish loading");
	}

	async verifyDefaults(): Promise<void> {
		await expectElementToHaveAttribute(this.merged(), "aria-checked", "true", {
			message: "Archiving merged pull requests' sessions should be on by default",
		});
		await expectElementToHaveAttribute(this.inactive(), "aria-checked", "true", {
			message: "Archiving inactive sessions should be on by default",
		});
		await expectElementToHaveAttribute(this.keepWithPullRequest(), "aria-checked", "false", {
			message: "Keeping sessions with a pull request should be off by default",
		});
		await expectElementToHaveValue(this.days(), "7", {
			message: "Inactive sessions should be archived after 7 days by default",
		});
	}

	async setInactive(on: boolean): Promise<void> {
		await click(this.inactive());
		await expectElementToHaveAttribute(this.inactive(), "aria-checked", String(on), {
			message: `Archiving inactive sessions should be ${on ? "on" : "off"}`,
		});
		if (on) {
			await expectElementToBeVisible(
				this.days(),
				"The days field should show with the inactivity rule",
			);
			await expectElementToBeVisible(
				this.keepWithPullRequest(),
				"The pull request rule should show with the inactivity rule",
			);
		} else {
			await expectElementToBeHidden(
				this.days(),
				"The days field should hide with the inactivity rule",
			);
			await expectElementToBeHidden(
				this.keepWithPullRequest(),
				"The pull request rule should hide with the inactivity rule",
			);
		}
	}
}
