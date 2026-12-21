import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { definePlugin, KernelOs } from "@kilo-desktop/kernel";
import type { MainKernel } from "@kilo-desktop/kernel/main";

import { SurveyPrompt } from "../../contracts";
import { renderShell } from "../../testing";
import { activateFrame } from "../frame";

const frameOnly = definePlugin({
	register(sdk) {
		activateFrame(sdk);
	},
});

const CAMPAIGN = { id: "2026-12", url: "https://survey.test/desktop" };

async function renderSurveyPrompt(options: { desktop?: boolean } = {}) {
	const opened: string[] = [];
	const host = await renderShell([], {
		desktop: options.desktop ?? true,
		shellWeb: frameOnly,
		flags: { "survey-prompt": true },
		shellMain: { surveyPrompt: { campaign: CAMPAIGN, showAfterMs: 0, today: () => "2026-12-04" } },
		beforeStart: (storage) =>
			storage.saved.set("survey-prompt", {
				launchDays: 2,
				lastLaunchDay: "2026-12-01",
				answered: [],
			}),
		beforeRender: (main: MainKernel) => {
			main.kernelSdk.domainObjects.provide(KernelOs, () => ({
				initialState: {},
				methods: {
					openExternal: ({ url }) => {
						opened.push(url);
						return true;
					},
					showItemInFolder: () => {},
					showLogs: () => ({ revealed: true }),
					logFilePath: () => "/logs/main.log",
				},
			}));
		},
	});
	const visible = () => host.main.kernelSdk.domainObjects.get(SurveyPrompt)!.getState().visible;
	return { ...host, opened, visible };
}

const card = () => page.getByTestId("survey-prompt");

describe("survey prompt", () => {
	it("invites people to the survey, and opens it on Let's go", async () => {
		const { opened, visible } = await renderSurveyPrompt();

		await expect.element(card()).toBeVisible();
		await expect.element(page.getByText("Got 7 minutes?")).toBeVisible();
		await expect
			.element(
				page.getByText(
					"Tell us how Kilo Desktop is working for you. Finish the survey and you're entered to win a $100 gift card.",
				),
			)
			.toBeVisible();

		await page.getByRole("button", { name: "Let's go" }).click();

		await expect.element(card()).not.toBeInTheDocument();
		await expect.poll(() => opened).toEqual(["https://survey.test/desktop?campaign=2026-12"]);
		expect(visible()).toBe(false);
	});

	it.each([["Skip"], ["Close survey invitation"]])("closes for good on %s", async (name) => {
		const { opened, storage } = await renderSurveyPrompt();
		await expect.element(card()).toBeVisible();

		await page.getByRole("button", { name }).click();

		await expect.element(card()).not.toBeInTheDocument();
		expect(opened).toEqual([]);
		expect(storage.saved.get("survey-prompt")).toMatchObject({ answered: [CAMPAIGN.id] });
	});

	it("isn't shown in browser mode", async () => {
		await renderSurveyPrompt({ desktop: false });

		await expect.element(page.getByTestId("app-sidebar")).toBeVisible();
		await expect.element(card()).not.toBeInTheDocument();
	});
});
