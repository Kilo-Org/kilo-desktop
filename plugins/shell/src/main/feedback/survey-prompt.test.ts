import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	definePlugin,
	KernelDataCollection,
	KernelFlagSource,
	KernelOs,
	KernelPlugins,
	KernelTelemetrySink,
	type FlagValue,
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

/** A flag source whose `survey-prompt` value a test changes while the app runs, as LaunchDarkly would. */
function surveyFlag(initial: boolean) {
	let values: Record<string, FlagValue> = { "survey-prompt": initial };
	const listeners = new Set<() => void>();
	const registration = {
		manifest: testManifest("test.flag-source", {
			contributes: { extensions: { "kernel/flag-source": [{ id: "source" }] } },
		}),
		entry: definePlugin({
			register(sdk) {
				sdk.extensions.implement(KernelFlagSource, "source", {
					values: () => values,
					subscribe: (listener) => {
						listeners.add(listener);
						return () => listeners.delete(listener);
					},
					identify: () => {},
				});
			},
		}),
	};
	const set = (enabled: boolean) => {
		values = { "survey-prompt": enabled };
		for (const listener of listeners) listener();
	};
	return { registration, set };
}

async function boot(
	options: {
		record?: Partial<SurveyRecord>;
		enabled?: boolean;
		/** The onboarding version recorded as finished; false while it isn't. */
		onboarded?: number | false;
		storage?: ReturnType<typeof createMemoryStorage>;
		campaign?: typeof CAMPAIGN;
		/** What the OS answers when asked to open the survey. */
		opens?: boolean;
	} = {},
) {
	const storage = options.storage ?? createMemoryStorage("/data/kilo.shell");
	if (options.record) storage.saved.set("survey-prompt", { ...options.record });
	const onboarded = options.onboarded ?? 2;
	if (onboarded !== false)
		storage.saved.set("onboarding", { onboarding: { outcome: "skipped", version: onboarded } });
	const sink = telemetrySink();
	const flag = surveyFlag(options.enabled ?? true);
	const opened: string[] = [];
	const kernel = createMainKernel({
		host: createTestHost(),
		registrations: [
			{
				manifest,
				definitions: SHELL_DEFINITIONS,
				entry: createShellMainEntry({
					surveyPrompt: {
						campaign: options.campaign ?? CAMPAIGN,
						showAfterMs: SHOW_AFTER_MS,
						today: () => TODAY,
					},
				}),
			},
			sink.registration,
			flag.registration,
		],
		hostServices: () => ({ storage }),
	});
	await kernel.start();
	kernel.kernelSdk.domainObjects.provide(KernelOs, () => ({
		initialState: {},
		methods: {
			openExternal: ({ url }) => {
				opened.push(url);
				return options.opens ?? true;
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
	return { kernel, prompt, visible, saved, storage, opened, events: sink.events, flag };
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

	it("waits for onboarding of the current version, not an outdated one the tour shows again", async () => {
		const { visible } = await boot({ record: DUE, onboarded: 1 });

		await waitAfterLaunch();

		expect(visible()).toBe(false);
	});

	it("hides when the flag turns off, even mid-wait", async () => {
		const shown = await boot({ record: DUE });
		await waitAfterLaunch();
		expect(shown.visible()).toBe(true);

		shown.flag.set(false);
		expect(shown.visible()).toBe(false);

		const waiting = await boot({ record: DUE });
		waiting.flag.set(false);
		await waitAfterLaunch();
		expect(waiting.visible()).toBe(false);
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
	it("keeps asking when the survey couldn't be opened", async () => {
		const storage = createMemoryStorage("/data/kilo.shell");
		const { prompt, visible, events, saved } = await boot({ storage, record: DUE, opens: false });
		await waitAfterLaunch();

		await prompt.methods.accept(undefined);

		expect(visible()).toBe(false);
		expect(saved()?.answered).toEqual([]);
		expect(events().map(([key]) => key)).toEqual(["survey-prompt-shown"]);
		const relaunched = await boot({ storage });
		await waitAfterLaunch();
		expect(relaunched.visible()).toBe(true);
	});

	it("never shows with a survey link that isn't a web address", async () => {
		const { visible } = await boot({
			record: DUE,
			campaign: { ...CAMPAIGN, url: "research.example/survey" },
		});

		await waitAfterLaunch();

		expect(visible()).toBe(false);
	});

	it("still starts kilo.shell when today's launch can't be saved", async () => {
		const storage = createMemoryStorage("/data/kilo.shell");
		const kv = storage.kv.bind(storage);
		storage.kv = (options) => {
			const store = kv(options);
			if (options.namespace !== "survey-prompt") return store;
			return {
				...store,
				set: () => {
					throw new Error("disk full");
				},
			};
		};

		const { kernel } = await boot({ storage });

		const plugins = kernel.kernelSdk.domainObjects.get(KernelPlugins)!.getState().plugins;
		expect(plugins["kilo.shell"]?.state).toBe("active");
	});
});
