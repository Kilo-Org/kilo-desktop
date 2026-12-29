import { afterEach, describe, expect, it } from "vitest";

import { SHELL_GLASS_ATTRIBUTE } from "@kilo-desktop/plugin-shell/contracts";

const root = document.documentElement;
const tint = () => getComputedStyle(root).getPropertyValue("--shell-glass-opacity").trim();

function showGlassContent(): HTMLElement {
	const content = document.createElement("div");
	content.setAttribute(SHELL_GLASS_ATTRIBUTE, "");
	const page = document.createElement("div");
	page.append(content);
	document.body.append(page);
	return page;
}

describe("shell glass tint", () => {
	afterEach(() => {
		document.body.replaceChildren();
		delete root.dataset.theme;
		root.style.removeProperty("--shell-glass-opacity");
	});

	it.each(["light", "dark"])("thins while glass content is in the page (%s)", (theme) => {
		if (theme === "dark") root.dataset.theme = "dark";
		const usual = Number.parseFloat(tint());

		const page = showGlassContent();
		expect(Number.parseFloat(tint())).toBeLessThan(usual);

		page.hidden = true;
		expect(Number.parseFloat(tint())).toBe(usual);
	});

	it("stays solid when sidebar vibrancy is off", () => {
		root.style.setProperty("--shell-glass-opacity", "100%");
		showGlassContent();
		expect(tint()).toBe("100%");
	});
});
