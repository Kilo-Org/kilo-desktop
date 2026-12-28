import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveText,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";
import { expect } from "@playwright/test";
import type { ElectronApplication } from "playwright";

type OpenedUrls = { __kiloE2eOpenedUrls?: string[] };
type BrowserStubScope = typeof globalThis &
	OpenedUrls & { __kiloE2eOriginalOpenExternal?: (url: string) => Promise<void> };

/**
 * kilo.shell's blocking full-window modal when the Kilo v1 CLI refuses to run
 * because this computer has moved to Kilo v2. Its restore link would open the
 * system browser, which Playwright can't observe, so `stubBrowser` swaps
 * `shell.openExternal` in the main process for a recorder; the click still
 * travels the real renderer → IPC → main path.
 */
export class MovedToV2Page {
	constructor(private readonly app: ElectronApplication) {}

	private readonly dialog = () => getLocatorByTestId("moved-to-v2-dialog");
	private readonly restoreStepsButton = () => getLocatorByTestId("moved-to-v2-restore-steps");
	private readonly serverSidebarNotice = () =>
		getLocatorByTestId("shell-notice-kilo.shell/server-failure");

	async verifyDialog(
		expected: { title: string; description: string; restoreLabel: string },
		timeoutMs: number,
	): Promise<void> {
		await expectElementToBeVisible(this.dialog(), {
			message: "The moved-to-v2 blocking modal should show over the window",
			timeout: timeoutMs,
		});
		await expectElementToContainText(this.dialog(), expected.title, {
			message: "The modal should name what happened",
		});
		await expectElementToContainText(this.dialog(), expected.description, {
			message: "The modal should explain it in the app's own words",
		});
		await expectElementToHaveText(this.restoreStepsButton(), expected.restoreLabel, {
			message: "The modal should offer the restore steps action",
		});
		await expectElementToBeHidden(this.serverSidebarNotice(), {
			message: "The sidebar server failure notice should not show for moved-to-v2",
		});
	}

	async openRestoreSteps(): Promise<void> {
		await click(this.restoreStepsButton());
		await expectElementToBeVisible(this.dialog(), {
			message: "Opening the restore steps should keep the blocking modal open",
		});
	}

	async stubBrowser(): Promise<void> {
		await this.app.evaluate(({ shell }) => {
			const scope = globalThis as BrowserStubScope;
			scope.__kiloE2eOriginalOpenExternal ??= shell.openExternal;
			scope.__kiloE2eOpenedUrls = [];
			shell.openExternal = async (url: string) => {
				scope.__kiloE2eOpenedUrls?.push(url);
			};
		});
	}

	async restoreBrowser(): Promise<void> {
		await this.app.evaluate(({ shell }) => {
			const scope = globalThis as BrowserStubScope;
			if (scope.__kiloE2eOriginalOpenExternal)
				shell.openExternal = scope.__kiloE2eOriginalOpenExternal;
			delete scope.__kiloE2eOriginalOpenExternal;
			delete scope.__kiloE2eOpenedUrls;
		});
	}

	async verifyOpenedUrl(url: string): Promise<void> {
		await expect
			.poll(() => this.openedUrls(), { message: `The system browser should open ${url}` })
			.toEqual([url]);
	}

	private openedUrls(): Promise<string[] | undefined> {
		return this.app.evaluate(() => (globalThis as OpenedUrls).__kiloE2eOpenedUrls);
	}
}
