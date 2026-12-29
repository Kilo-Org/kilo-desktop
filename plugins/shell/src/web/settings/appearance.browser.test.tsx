import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { themeCss } from "@kilo-desktop/ui/themes/app-themes";

import { Appearance } from "../../contracts";
import { renderShell } from "../../testing";

describe("appearance settings", () => {
	it("turns off sidebar glass and switches the colour theme", async () => {
		const { main } = await renderShell();
		window.location.hash = "#/settings/appearance";

		await page.getByTestId("appearance-sidebar-vibrancy").click();
		await page.getByTestId("appearance-color-theme").click();
		await page.getByTestId("appearance-color-theme-nord").click();

		await expect
			.poll(() => main.kernelSdk.domainObjects.get(Appearance)!.getState())
			.toMatchObject({
				sidebarVibrancy: false,
				themeId: "nord",
			});
		await expect
			.poll(() => document.documentElement.style.getPropertyValue("--shell-glass-opacity"))
			.toBe("100%");
		expect(document.documentElement.style.getPropertyValue("--shell-glass-content-opacity")).toBe(
			"100%",
		);
	});

	it("repaints Anaconda's own palette when switching back to the theme accent", async () => {
		const { main } = await renderShell();
		await main.kernelSdk.domainObjects
			.get(Appearance)!
			.methods.update({ themeId: "anaconda", accentId: "blue" });
		window.location.hash = "#/settings/appearance";

		await page.getByTestId("appearance-accent-theme").click();

		const appTheme = () => document.getElementById("app-theme")?.textContent ?? "";
		await expect.poll(appTheme).toBe(themeCss({ themeId: "anaconda", accentId: "theme" }));
		expect(appTheme()).not.toContain("#93c5fd");
	});

	it("exposes accessible slider names for interface and chat text size", async () => {
		await renderShell();
		window.location.hash = "#/settings/appearance";

		await expect.element(page.getByRole("slider", { name: "Interface text size" })).toBeVisible();
		await expect.element(page.getByRole("slider", { name: "Chat text size" })).toBeVisible();
	});

	it("applies, caches, and remembers a custom hex accent from the color picker", async () => {
		const { main } = await renderShell();
		window.location.hash = "#/settings/appearance";

		const customSwatch = page.getByTestId("appearance-custom-accent");
		await customSwatch.click();
		await expect.element(page.getByTestId("color-picker-popover")).toBeVisible();

		const hexInput = page.getByTestId("color-picker-hex");
		await hexInput.fill("#38BDF8");

		const appTheme = () => document.getElementById("app-theme")?.textContent ?? "";
		await expect
			.poll(() => main.kernelSdk.domainObjects.get(Appearance)!.getState().accentId)
			.toBe("#38bdf8");
		await expect.poll(appTheme).toBe(themeCss({ themeId: "kilo", accentId: "#38bdf8" }));
		await expect
			.poll(() => JSON.parse(localStorage.getItem("appTheme:v1") ?? "{}"))
			.toMatchObject({
				themeId: "kilo",
				accentId: "#38bdf8",
				customAccent: {
					dark: { color: "#38bdf8" },
				},
			});

		// Invalid input reverts on blur without overwriting the saved custom accent.
		await hexInput.fill("nope");
		await userEvent.keyboard("{Tab}");
		await expect.element(hexInput).toHaveValue("#38BDF8");
		await expect
			.poll(() => main.kernelSdk.domainObjects.get(Appearance)!.getState().accentId)
			.toBe("#38bdf8");

		// Close popover before switching to a preset and back to custom.
		await customSwatch.click();
		await page.getByTestId("appearance-accent-blue").click();
		await expect
			.poll(() => main.kernelSdk.domainObjects.get(Appearance)!.getState().accentId)
			.toBe("blue");

		await customSwatch.click();
		await expect
			.poll(() => main.kernelSdk.domainObjects.get(Appearance)!.getState().accentId)
			.toBe("#38bdf8");
	});
});
