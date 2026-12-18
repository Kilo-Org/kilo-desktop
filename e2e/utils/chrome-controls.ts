import { expect } from "@playwright/test";
import {
	expectElementToBeEnabled,
	expectElementToBeVisible,
	focus,
	getLocatorByRole,
} from "@anaconda/playwright-utils";

/** A chrome control by accessible name: visible, enabled and reachable by Tab. */
export async function verifyNamedChromeButton(name: string): Promise<void> {
	const control = getLocatorByRole("button", { name, exact: true });
	await expectElementToBeVisible(control, `The "${name}" control should be visible`);
	await expectElementToBeEnabled(control, `The "${name}" control should be enabled`);
	// `focus()` also works on tabindex="-1", so check sequential focusability first.
	const tabIndex = await control.evaluate((element) => (element as HTMLElement).tabIndex);
	expect(tabIndex, `The "${name}" control should be in the Tab order`).toBeGreaterThanOrEqual(0);
	await focus(control);
	await expect(control, `The "${name}" control should take keyboard focus`).toBeFocused();
}
