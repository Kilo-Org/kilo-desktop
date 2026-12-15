import {
	click,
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
 * kilo.shell's notice about the Kilo server, at the foot of the sidebar.
 * Its link would open the system browser, which Playwright can't observe, so
 * `stubBrowser` swaps `shell.openExternal` in the main process for a recorder;
 * the click still travels the real renderer → command → IPC → main path.
 */
export class ServerNoticePage {
	constructor(private readonly app: ElectronApplication) {}

	private readonly notice = (id: string) => getLocatorByTestId(`shell-notice-${id}`);
	private readonly detailToggle = (id: string) =>
		getLocatorByTestId(`shell-notice-detail-toggle-${id}`);
	private readonly detail = (id: string) => getLocatorByTestId(`shell-notice-detail-${id}`);
	private readonly action = (id: string) => getLocatorByTestId(`shell-notice-action-${id}`);

	async verifyNotice(
		id: string,
		expected: { title: string; description: string; actionLabel: string },
		timeoutMs: number,
	): Promise<void> {
		await expectElementToBeVisible(this.notice(id), {
			message: "The Kilo server notice should show in the sidebar",
			timeout: timeoutMs,
		});
		await expectElementToContainText(this.notice(id), expected.title, {
			message: "The notice should name what happened",
		});
		await expectElementToContainText(this.notice(id), expected.description, {
			message: "The notice should explain it in the app's own words",
		});
		await expectElementToHaveText(this.action(id), expected.actionLabel, {
			message: "The notice should offer its action",
		});
	}

	async verifyDetailContains(id: string, text: string): Promise<void> {
		await click(this.detailToggle(id));
		await expectElementToContainText(this.detail(id), text, {
			message: "The notice's details should show the Kilo CLI's own output",
		});
	}

	async runAction(id: string): Promise<void> {
		await click(this.action(id));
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
