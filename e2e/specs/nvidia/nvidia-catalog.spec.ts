import { test } from "../../fixtures/nvidia.js";

test.describe("NVIDIA models", () => {
	test("adds an NVIDIA tab to the Local Model Server catalog @smoke", async ({
		appShellPage,
		localModelServerPage,
		nvidiaCatalogPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await localModelServerPage.open();
		await nvidiaCatalogPage.openCatalog();
		await nvidiaCatalogPage.verifyNvidiaTab();
	});
});
