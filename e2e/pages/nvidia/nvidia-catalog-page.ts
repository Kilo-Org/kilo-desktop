import { click, expectElementToBeVisible, getLocatorByTestId } from "@anaconda/playwright-utils";

/**
 * kilo.nvidia's catalog, as a tab of kilo.local-inference's model catalog
 * dialog (Settings → Local Model Server → Add model → From catalog). Both
 * `local-model-catalog` and `nvidia-models` are on in `package:e2e` builds.
 */
export class NvidiaCatalogPage {
	private readonly addModel = () => getLocatorByTestId("local-model-server-add-model");
	private readonly fromCatalog = () => getLocatorByTestId("local-model-server-open-catalog");
	private readonly catalogDialog = () => getLocatorByTestId("local-model-catalog-dialog");
	private readonly nvidiaTab = () =>
		getLocatorByTestId("model-catalog-source-kilo.nvidia/nvidia-models");
	private readonly catalog = () => getLocatorByTestId("local-model-catalog");

	async openCatalog(): Promise<void> {
		await click(this.addModel());
		await click(this.fromCatalog());
		await expectElementToBeVisible(this.catalogDialog(), "The model catalog dialog should open");
	}

	/** The NVIDIA tab shows its catalog: its models, or why this machine has none. */
	async verifyNvidiaTab(): Promise<void> {
		await expectElementToBeVisible(this.nvidiaTab(), "The catalog should offer an NVIDIA tab");
		await click(this.nvidiaTab());
		await expectElementToBeVisible(this.catalog(), "The NVIDIA tab should show its catalog");
	}
}
