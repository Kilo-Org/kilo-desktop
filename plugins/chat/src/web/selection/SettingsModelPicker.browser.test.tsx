import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";

import { renderInKernel } from "../../test/kernel-harness";
import { SettingsModelPicker } from "./SettingsModelPicker";

afterEach(() => cleanup());

async function renderPicker(props: Partial<Parameters<typeof SettingsModelPicker>[0]> = {}) {
	const onChange = vi.fn();
	const host = await renderInKernel(
		<SettingsModelPicker aria-label="Default model" value={null} onChange={onChange} {...props} />,
	);
	return { screen: host.screen, onChange };
}

describe("SettingsModelPicker", () => {
	it("shows the field's model and saves another picked from kilo.core's catalog", async () => {
		const { screen, onChange } = await renderPicker({ value: "acme/fast-1" });

		const trigger = screen.getByRole("button", { name: "Default model" });
		await expect.element(trigger.getByText("Fast One")).toBeVisible();
		await trigger.click();
		await screen.getByRole("option", { name: /Deep Two/ }).click();

		expect(onChange).toHaveBeenCalledWith("acme/deep-2");
	});

	it("leaves out effort when the field doesn't take one", async () => {
		const { screen } = await renderPicker({ value: "acme/deep-2" });

		await screen.getByRole("button", { name: "Default model" }).click();
		await expect.element(screen.getByRole("option", { name: /Deep Two/ })).toBeVisible();
		await expect.element(screen.getByTestId("kilo-model-selector-effort")).not.toBeInTheDocument();
	});

	it("shows effort when the field takes one", async () => {
		const { screen } = await renderPicker({ value: "acme/deep-2", onEffortChange: vi.fn() });

		await screen.getByRole("button", { name: "Default model" }).click();
		await expect.element(screen.getByTestId("kilo-model-selector-effort")).toBeVisible();
	});

	it("can't be opened while disabled", async () => {
		const { screen } = await renderPicker({ value: "acme/fast-1", disabled: true });

		await expect.element(screen.getByRole("button", { name: "Default model" })).toBeDisabled();
	});
});
