import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import type { LocalModel } from "@kilo-desktop/plugin-local-inference/contracts";

import { NVIDIA_MODEL_CATALOG_SOURCE } from "../../contracts";
import {
	BEST_IDENTITY,
	bestDownload,
	renderNvidiaOnboarding,
	type NvidiaOnboardingOptions,
} from "../../test/onboarding-host";

const STEP = "kilo.nvidia/recommended-model";
const overlay = () => page.getByTestId("onboarding-overlay");
const heading = () => page.getByRole("heading", { name: "Run a coding model on your GPU" });
const install = () => page.getByRole("button", { name: "Install" });
const skip = () => page.getByTestId("onboarding-skip");
const continueButton = () => page.getByTestId("onboarding-continue");

const installedBest: LocalModel = {
	id: "installed",
	name: "Best Coder 27B (Q4_K_M)",
	path: "/models/best.gguf",
	available: true,
	addedAt: 1,
	catalog: BEST_IDENTITY,
};

async function openStep(options: NvidiaOnboardingOptions = {}) {
	const host = await renderNvidiaOnboarding(options);
	await walkToStep();
	await expect.element(heading()).toBeVisible();
	return host;
}

/** Passes work style, the step before this one (without a Kilo account there is no sign-in step). */
async function walkToStep() {
	await expect.element(overlay()).toHaveAttribute("data-step", "kilo.shell/work-style");
	await continueButton().click();
}

describe("the NVIDIA onboarding step", () => {
	it("offers the catalog's best coding model and can be skipped", async () => {
		const { recommendedModels, startDownload } = await openStep();

		expect(recommendedModels).toHaveBeenCalledWith({ source: NVIDIA_MODEL_CATALOG_SOURCE });
		const card = page.getByTestId("onboarding-nvidia-model");
		await expect.element(card.getByText("Best Coder 27B", { exact: true })).toBeVisible();
		await expect.element(card.getByTestId("onboarding-nvidia-publisher")).toHaveTextContent("Qwen");
		await expect.element(card.getByText("Runs Great", { exact: true })).toBeVisible();
		await expect.element(card.getByText("~62–93 tokens/sec")).toBeVisible();
		await expect.element(card.getByText("18 GB download")).toBeVisible();
		await expect.element(page.getByText("Second Coder 27B")).not.toBeInTheDocument();
		await expect.element(continueButton()).not.toBeInTheDocument();

		await skip().click();

		await expect.element(overlay()).not.toBeInTheDocument();
		expect(startDownload).not.toHaveBeenCalled();
	});

	it("shows the download's progress and lets the person move on while it runs", async () => {
		const { startDownload, cancelDownload, setDownload } = await openStep();

		await install().click();

		await expect.poll(() => startDownload).toHaveBeenCalledWith(BEST_IDENTITY);
		const progress = page.getByRole("progressbar", { name: "Best Coder 27B download progress" });
		await expect.element(progress).toHaveAttribute("aria-valuenow", "0");
		await setDownload(bestDownload({ transferredBytes: 9 * 1024 ** 3, percentage: 50 }));
		await expect.element(progress).toHaveAttribute("aria-valuenow", "50");
		await expect.element(page.getByText("9 of 18 GB")).toBeVisible();

		await expect.element(skip()).not.toBeInTheDocument();
		await continueButton().click();

		await expect.element(overlay()).not.toBeInTheDocument();
		expect(cancelDownload).not.toHaveBeenCalled();
	});

	it("cancels a download and offers the model again", async () => {
		const { cancelDownload } = await openStep();
		await install().click();

		await page.getByRole("button", { name: "Cancel Best Coder 27B download" }).click();

		await expect.poll(() => cancelDownload).toHaveBeenCalledWith(BEST_IDENTITY);
		await expect.element(install()).toBeEnabled();
		await expect.element(skip()).toBeVisible();
	});

	it("surfaces a failed cancel while downloading and clears it when cancel succeeds", async () => {
		const { cancelDownload } = await openStep();
		cancelDownload.mockRejectedValueOnce(new Error("busy"));
		await install().click();
		const cancel = page.getByRole("button", { name: "Cancel Best Coder 27B download" });

		await cancel.click();
		await expect.element(page.getByRole("alert")).toBeVisible();

		await cancel.click();
		await expect.element(install()).toBeEnabled();
		await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
	});

	it("says why a download failed and tries it again", async () => {
		const { startDownload, setDownload } = await openStep();
		await install().click();
		await expect.poll(() => startDownload).toHaveBeenCalledTimes(1);

		await setDownload(bestDownload({ status: "failed", error: "There is not enough disk space." }));

		await expect.element(page.getByText("There is not enough disk space.")).toBeVisible();
		await expect.element(skip()).toBeVisible();
		await page.getByRole("button", { name: "Try again" }).click();
		await expect.poll(() => startDownload).toHaveBeenCalledTimes(2);
		await expect.element(page.getByRole("progressbar")).toBeVisible();
	});

	it("says why a download could not start", async () => {
		const { startDownload } = await openStep();
		startDownload.mockRejectedValueOnce(new Error("offline"));

		await install().click();

		await expect.element(page.getByRole("alert")).toBeVisible();
		await expect.element(page.getByRole("button", { name: "Try again" })).toBeEnabled();
	});

	it("shows the model as installed once it is in the Local Model Server", async () => {
		const { setModels } = await openStep();

		await setModels([installedBest]);

		await expect.element(page.getByText("Installed", { exact: true })).toBeVisible();
		await expect.element(continueButton()).toBeVisible();
		await expect.element(skip()).not.toBeInTheDocument();
	});

	it("can retry, or be skipped, when the catalog can't be read", async () => {
		let reads = 0;
		await openStep({
			recommend: async () => {
				reads += 1;
				if (reads === 1) throw new Error("offline");
				return { coding: [], small: [] };
			},
		});

		await expect.element(page.getByText("Could not load NVIDIA’s models")).toBeVisible();
		await expect.element(skip()).toBeVisible();
		await page.getByRole("button", { name: "Try again" }).click();

		await expect.element(page.getByTestId("onboarding-nvidia-none")).toBeVisible();
		await expect.element(continueButton()).toBeVisible();
	});

	it("is offered when hardware detection finishes after onboarding opened", async () => {
		const { setSupported } = await renderNvidiaOnboarding({ supported: false });
		await expect.element(overlay()).toHaveAttribute("data-step", "kilo.shell/work-style");

		await setSupported(true);
		await walkToStep();

		await expect.element(heading()).toBeVisible();
	});

	it.each([
		["without an NVIDIA GPU", { supported: false }],
		["while the model catalog is off", { catalog: false }],
	])("is not offered %s", async (_case, options) => {
		await renderNvidiaOnboarding(options);

		await walkToStep();

		await expect.element(overlay()).not.toBeInTheDocument();
		await expect.element(page.getByTestId("app-sidebar")).toBeVisible();
	});

	it("goes by its contribution id", async () => {
		await openStep();
		await expect.element(overlay()).toHaveAttribute("data-step", STEP);
	});
});
