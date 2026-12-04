import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	definePlugin,
	KernelDataCollection,
	KernelOs,
	KernelTelemetrySink,
	type TelemetryEnvelope,
} from "@kilo-desktop/kernel";
import { createMainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost, testManifest } from "@kilo-desktop/kernel/testing";

import manifest from "../../../plugin.json";
import { Onboarding, SHELL_DEFINITIONS, SurveyPrompt } from "../../contracts";
import { createShellMainEntry } from "../entry";
import type { SurveyRecord } from "./policy";

const CAMPAIGN = { id: "2026-12", url: "https://survey.test/desktop" };
const TODAY = "2026-12-04";

/** The tests' wait after launch; time only moves when a test advances it. */
const SHOW_AFTER_MS = 30_000;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
	vi.useRealTimers();
});

/** Lets the wait after launch pass. */
const waitAfterLaunch = () => vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);

function telemetrySink() {
	const delivered: Pick<TelemetryEnvelope, "key" | "data">[] = [];
	const registration = {
		manifest: testManifest("test.telemetry-sink", {
			contributes: { extensions: { "kernel/telemetry-sink": [{ id: "sink" }] } },
		}),
		entry: definePlugin({
			register(sdk) {
				sdk.extensions.implement(KernelTelemetrySink, "sink", {
					deliver: ({ key, data }) => void delivered.push({ key, data }),
				});
			},
		}),
	};
	/** The survey prompt's own events (kilo.shell sends others, such as reading preferences, at launch). */
	const events = () =>
		delivered
			.filter(({ key }) => key.startsWith("kilo.shell/survey-prompt-"))
			.map(({ key, data }) => [key.replace("kilo.shell/", ""), data]);
	return { registration, events };
}

async function boot(
	options: {
		record?: Partial<SurveyRecord>;
		enabled?: boolean;
		onboarded?: boolean;
		storage?: ReturnType<typeof createMemoryStorage>;
	} = {},
) {
	const storage = options.storage ?? createMemoryStorage("/data/kilo.shell");
	if (options.record) storage.saved.set("survey-prompt", { ...options.record });
	if (options.onboarded ?? true)
		storage.saved.set("onboarding", { onboarding: { outcome: "skipped", version: 2 } });
	const sink = telemetrySink();
	const opened: string[] = [];
	const kernel = createMainKernel({
		host: createTestHost({ flagOverrides: { "survey-prompt": options.enabled ?? true } }),
		registrations: [
			{
				manifest,
				definitions: SHELL_DEFINITIONS,
				entry: createShellMainEntry({
					surveyPrompt: {
						campaign: CAMPAIGN,
						showAfterMs: SHOW_AFTER_MS,
						today: () => TODAY,
					},
				}),
			},
			sink.registration,
		],
		hostServices: () => ({ storage }),
	});
	await kernel.start();
	kernel.kernelSdk.domainObjects.provide(KernelOs, () => ({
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
	kernel.kernelSdk.domainObjects.provide(KernelDataCollection, () => ({
		initialState: { choice: true, allowed: true, installationId: "i", environment: "test" },
		methods: { setChoice: () => {} },
	}));
	const prompt = kernel.kernelSdk.domainObjects.get(SurveyPrompt)!;
	const visible = () => prompt.getState().visible;
	const saved = () => storage.saved.get("survey-prompt") as SurveyRecord | undefined;
	return { kernel, prompt, visible, saved, storage, opened, events: sink.events };
}

const DUE: Partial<SurveyRecord> = { launchDays: 2, lastLaunchDay: "2026-12-01", answered: [] };

describe("survey prompt", () => {
	it("counts today's launch, once", async () => {
		const storage = createMemoryStorage("/data/kilo.shell");
		await boot({ storage, enabled: false });
		await boot({ storage, enabled: false });

		expect(storage.saved.get("survey-prompt")).toMatchObject({
			launchDays: 1,
			lastLaunchDay: TODAY,
		});
	});

	it("shows on the third launch day, a moment after launch, and reports it", async () => {
		const { visible, events } = await boot({ record: DUE });
		expect(visible()).toBe(false);

		await waitAfterLaunch();

		expect(visible()).toBe(true);
		expect(events()).toEqual([["survey-prompt-shown", { campaign: CAMPAIGN.id }]]);
	});

	it("waits for onboarding, then shows", async () => {
		const { visible, kernel } = await boot({ record: DUE, onboarded: false });
		await waitAfterLaunch();
		expect(visible()).toBe(false);

		await kernel.kernelSdk.domainObjects.get(Onboarding)!.methods.complete(undefined);
		await waitAfterLaunch();

		expect(visible()).toBe(true);
	});

	it("stays hidden while the flag is off", async () => {
		const { visible } = await boot({ record: DUE, enabled: false });

		await waitAfterLaunch();

		expect(visible()).toBe(false);
	});

	it("opens the survey on accept and never asks again", async () => {
		const storage = createMemoryStorage("/data/kilo.shell");
		const { prompt, visible, opened, events } = await boot({ storage, record: DUE });
		await waitAfterLaunch();

		await prompt.methods.accept(undefined);

		expect(visible()).toBe(false);
		expect(opened).toEqual(["https://survey.test/desktop?campaign=2026-12"]);
		expect(events().at(-1)).toEqual(["survey-prompt-accepted", { campaign: CAMPAIGN.id }]);
		const relaunched = await boot({ storage });
		await waitAfterLaunch();
		expect(relaunched.visible()).toBe(false);
	});

	it("never asks again once skipped", async () => {
		const { prompt, visible, opened, events, saved } = await boot({ record: DUE });
		await waitAfterLaunch();

		await prompt.methods.decline(undefined);

		expect(visible()).toBe(false);
		expect(opened).toEqual([]);
		expect(saved()?.answered).toEqual([CAMPAIGN.id]);
		expect(events().at(-1)).toEqual(["survey-prompt-declined", { campaign: CAMPAIGN.id }]);
	});

	it("asks again next launch when it was left unanswered", async () => {
		const storage = createMemoryStorage("/data/kilo.shell");
		await boot({ storage, record: DUE });
		await waitAfterLaunch();

		const relaunched = await boot({ storage });
		await waitAfterLaunch();

		expect(relaunched.visible()).toBe(true);
	});
});
