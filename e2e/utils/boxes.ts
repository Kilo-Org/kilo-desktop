import type { Locator } from "@playwright/test";
import { expect } from "@playwright/test";

/** The element's laid-out box, failing with `name` when it has none. */
export async function boxOf(locator: Locator, name: string) {
	const box = await locator.boundingBox();
	expect(box, `${name} should be laid out`).not.toBeNull();
	return box!;
}
