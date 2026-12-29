import { afterEach, describe, expect, it } from "vitest";

import { SHELL_GLASS_ATTRIBUTE } from "@kilo-desktop/plugin-shell/contracts";

const root = document.documentElement;

/** Alpha of the first colour in a computed value, e.g. `color(srgb 1 1 1 / 0.35)`. */
const alpha = (value: string) => Number(/\/ ([\d.]+)\)/.exec(value)?.[1] ?? 1);
const windowTint = () => alpha(getComputedStyle(root).backgroundColor);
const cutOut = () => getComputedStyle(document.body, "::after");

function showGlassContent(): { page: HTMLElement; content: HTMLElement } {
	const content = document.createElement("div");
	content.setAttribute(SHELL_GLASS_ATTRIBUTE, "");
	content.style.cssText = "position:relative;margin:40px 10px 0 200px;height:120px";
	const page = document.createElement("div");
	page.style.overflow = "hidden";
	page.append(content);
	document.body.append(page);
	return { page, content };
}

describe("shell glass", () => {
	afterEach(() => {
		document.body.replaceChildren();
		delete root.dataset.theme;
		delete root.dataset.windowGlass;
		root.removeAttribute("style");
	});

	it.each(["light", "dark"])(
		"thins the tint behind glass content and nowhere else (%s)",
		(theme) => {
			if (theme === "dark") root.dataset.theme = "dark";
			root.dataset.windowGlass = "";
			const usual = windowTint();
			const { page, content } = showGlassContent();

			expect(getComputedStyle(root).backgroundColor).toBe("rgba(0, 0, 0, 0)");
			expect(alpha(cutOut().backgroundColor)).toBeLessThan(usual);
			expect(alpha(cutOut().boxShadow)).toBe(usual);

			const box = content.getBoundingClientRect();
			expect(Number.parseFloat(cutOut().left)).toBeCloseTo(box.left);
			expect(Number.parseFloat(cutOut().top)).toBeCloseTo(box.top);
			expect(Number.parseFloat(cutOut().width)).toBeCloseTo(box.width);
			expect(Number.parseFloat(cutOut().height)).toBeCloseTo(box.height);

			page.hidden = true;
			expect(windowTint()).toBe(usual);
			expect(cutOut().content).toBe("none");
		},
	);

	it("leaves the tint alone in a window with no glass behind it", () => {
		const usual = windowTint();
		showGlassContent();
		expect(windowTint()).toBe(usual);
		expect(cutOut().content).toBe("none");
	});

	it("ignores glass content that is itself hidden", () => {
		root.dataset.windowGlass = "";
		const usual = windowTint();
		const { content } = showGlassContent();
		content.hidden = true;
		expect(windowTint()).toBe(usual);
		expect(cutOut().content).toBe("none");
	});
});
